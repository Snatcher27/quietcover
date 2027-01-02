// Keeps the rounds going from GitHub Actions (.github/workflows/rounds.yml), with wallets of its own
// that are all derived from one secret, RUNNER_SEED. It does what
// `visitor.ts maintain 6 --daily 24` does.
// Run: node scripts/runner.ts addresses                the runner's seven addresses, and nothing else
//      node scripts/runner.ts run                      one pass, once it owns the contract and has money
//      node scripts/runner.ts hand-over <address> <tBNB> <code>
//                                                      as the deployer: gives the runner the contract; the
//                                                      address and code are as `addresses` printed them
//      node scripts/runner.ts give-back <address>      the runner gives the contract to <address>
// `run` takes MAX_SPEND_BNB (in all), DAILY_SPEND_BNB and RUNNER_TEMP, a folder outside the repository.
import { createHmac, scryptSync } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeFunctionData,
  formatEther,
  getAddress,
  isAddress,
  keccak256,
  parseEther,
  toBytes,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import {
  artifact,
  cli,
  derivedSecret,
  liveContext,
  readJson,
  requireEnv,
  spendCap,
  writeJson,
  type Context,
} from './chain.ts';
import { deploymentPath, requireDeployment, type Deployment } from './deploy.ts';
import { DailyLimitError, maintain, type VisitorOptions } from './visitor.ts';
import { bscTestnetZama } from './zama.ts';

const MIN_SEED = 40;
/** A seed typed at random has far more different characters than this. */
const MIN_DIFFERENT = 16;
/** The six wallets that take part, and one more that the keys file has room for. */
const WALLETS = 7;
const ROUNDS_OPEN = 6;
/** In any 24 hours. What they cost also has to fit DAILY_SPEND_BNB in the workflow. */
const ROUNDS_A_DAY = 24;
/** A wallet of ours that holds less than this needs more soon. */
const LOW_MONEY = parseEther('0.02');
/** Pays the fees of guest wallets (web/worker). Its key comes from GUEST_SEED: another seed is another address. */
export const GUEST_PAYER: Address = '0xeedE29dD0AeE8D0E7E9F6E376CeDF5EB27d2B862';

export interface RunnerKeys {
  owner: Hex;
  wallets: Hex[];
}

/** What fingers run along: keyboard rows and columns, the alphabet and the digits, both ways. */
const PATHS = [
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  '1qaz',
  '2wsx',
  '3edc',
  '4rfv',
  '5tgb',
  '6yhn',
  '7ujm',
  'abcdefghijklmnopqrstuvwxyz',
  '01234567890',
  '!@#$%^&*()',
].flatMap((path) => [path, Array.from(path).reverse().join('')]);

/** More than a third of it in runs of three or more, or a block of eight that is there twice. */
function guessable(seed: string): boolean {
  const text = seed.toLowerCase();
  const inRuns = new Set<number>();
  for (let i = 0; i + 3 <= text.length; i++) {
    const run = text.slice(i, i + 3);
    if (PATHS.some((path) => path.includes(run)) || new Set(run).size === 1) {
      inRuns
        .add(i)
        .add(i + 1)
        .add(i + 2);
    }
  }
  return inRuns.size * 3 > text.length || /(.{8}).*\1/.test(text);
}

/** The seed, without the spaces a phone may add. An error never quotes it. */
export function checkSeed(seed: string | undefined): string {
  const trimmed = seed?.trim() ?? '';
  if (trimmed.length < MIN_SEED || new Set(trimmed).size < MIN_DIFFERENT || guessable(trimmed)) {
    throw new Error(
      `RUNNER_SEED must be a password of at least ${String(MIN_SEED)} characters, ${String(MIN_DIFFERENT)} or more ` +
        'of them different, without keyboard, alphabet or digit runs or repeated blocks: use one that a ' +
        'password manager generates',
    );
  }
  return trimmed;
}

/**
 * scrypt with a fixed salt, so that the same seed always gives the same wallets, and a cost that
 * makes each guess at the seed take about a second and 512 MiB. Changing any of this changes every
 * address.
 */
const SALT = 'quietcover runner v1';
const SCRYPT = { N: 2 ** 19, r: 8, p: 1, maxmem: 2 ** 30 };

export function runnerKeys(seed: string | undefined): RunnerKeys {
  const master = scryptSync(checkSeed(seed), SALT, 32, SCRYPT);
  const key = (label: string): Hex => `0x${createHmac('sha256', master).update(label).digest('hex')}`;
  return { owner: key('owner'), wallets: Array.from({ length: WALLETS }, (_, i) => key(`wallet ${String(i)}`)) };
}

/** Shows that an address is the one `addresses` printed as the owner. It is not a secret. */
export function confirmationCode(address: string): string {
  return keccak256(toBytes(`quietcover runner owner ${address}`)).slice(2, 10);
}

export function addressesOf({ owner, wallets }: RunnerKeys): string[] {
  const address = (key: Hex) => privateKeyToAccount(key).address;
  return [
    `owner and funding: ${address(owner)} (hand-over code ${confirmationCode(address(owner))})`,
    ...wallets.slice(0, WALLETS - 1).map((key, i) => `test wallet ${String(i + 1)}: ${address(key)}`),
  ];
}

/** The test wallets' keys, as the scripts read them: for their owner only, outside the repository. */
export function writeKeys(path: string, { wallets }: RunnerKeys): void {
  writeJson(path, wallets, 0o600);
}

/** Runs `body` with the keys file there, and removes the file however `body` ends. */
export async function withKeys<T>(path: string, keys: RunnerKeys, body: () => Promise<T>): Promise<T> {
  writeKeys(path, keys);
  try {
    return await body();
  } finally {
    rmSync(path, { force: true });
  }
}

/** What may be spent over the journal's life, with `before` of it spent when today's first run began. */
export function spendingCap(cap: { spent: bigint; before: bigint; total: bigint; daily: bigint }): bigint {
  const today = cap.before + cap.daily;
  return today < cap.total ? today : cap.total;
}

const coverOf = (deployment: Deployment) =>
  ({ address: deployment.quietCover, abi: artifact('QuietCover').abi }) as const;

/** Noted once the runner has owned the contract, and cleared when it gives the contract back. */
const ownedKey = (deployment: Deployment) => `owned QuietCover ${deployment.quietCover}`;

async function ownerOf({ publicClient, sender }: Context, deployment: Deployment): Promise<Address> {
  const cover = coverOf(deployment);
  return getAddress(await sender.read((at) => publicClient.readContract({ ...cover, functionName: 'owner', ...at })));
}

/** Test wallets of ours that are on record, which must not end up owning the contract. */
function knownWallets(): Address[] {
  const path = fileURLToPath(new URL('../docs/rehearsal.json', import.meta.url));
  const { rounds } = readJson(path) as { rounds: { participants: { address: Address }[] }[] };
  return rounds.flatMap((round) => round.participants.map(({ address }) => address));
}

/** Refuses an address that the contract, once given to it, could be lost at. */
async function checkNewOwner(publicClient: PublicClient, address: string, refused: Address[]): Promise<Address> {
  if (!isAddress(address, { strict: false }) || getAddress(address) !== address) {
    throw new Error(`"${address}" is not an address with its checksum: copy it with its capitals, as it was printed`);
  }
  if ([zeroAddress, ...knownWallets(), ...refused].some((other) => getAddress(other) === address)) {
    throw new Error(`${address} is refused: it is the zero address, the contract itself or a test wallet of ours`);
  }
  if ((await publicClient.getCode({ address })) !== undefined) {
    throw new Error(`${address} has code: the contract can only be given to a wallet`);
  }
  return address;
}

async function transfer(context: Context, deployment: Deployment, to: Address, name: string) {
  const { account, sender } = context;
  const data = encodeFunctionData({ abi: coverOf(deployment).abi, functionName: 'transferOwnership', args: [to] });
  await sender.send(name, account, { to: deployment.quietCover, data }, { repeat: true });
}

/** Only says so: nothing else depends on it, not even on whether the nodes answer. */
async function warnOfLowMoney({ account, publicClient, log }: Context): Promise<void> {
  for (const [whose, address] of [
    ['this runner', account.address],
    ['the guest payer', GUEST_PAYER],
  ] as const) {
    const held = await publicClient.getBalance({ address }).catch(() => undefined);
    if (held !== undefined && held < LOW_MONEY) {
      log(`::warning::the wallet of ${whose}, ${address}, holds only ${formatEther(held)} BNB: send it test BNB`);
    }
  }
}

/**
 * One pass, or a quiet line while the runner has not been set up. Once it has owned the contract,
 * losing it or all its money is a failure.
 */
export async function runRounds(options: VisitorOptions): Promise<void> {
  const { account, publicClient, sender, deployment, log } = options;
  const owned = Boolean(sender.note(ownedKey(deployment)));
  const of = `QuietCover ${deployment.quietCover}`;
  if ((await ownerOf(options, deployment)) !== account.address) {
    if (owned) throw new Error(`${account.address} no longer owns ${of}: no round can be opened`);
    log(`${account.address} does not own ${of} yet: nothing to do`);
    return;
  }
  await warnOfLowMoney(options);
  if ((await sender.read((at) => publicClient.getBalance({ address: account.address, ...at }))) === 0n) {
    if (owned) throw new Error(`${account.address} has no money left: send it test BNB`);
    log(`${account.address} has no money yet: nothing to do`);
    return;
  }
  sender.note(ownedKey(deployment), 'yes');
  try {
    await maintain({ daily: ROUNDS_A_DAY, ...options, wanted: ROUNDS_OPEN });
  } catch (error) {
    // Everything was served; only no further round may be opened today.
    if (!(error instanceof DailyLimitError)) throw error;
    log(`::warning::${error.message}`);
  }
}

/**
 * Makes `runner`, confirmed by the code printed with it, the contract's owner and tops it up to
 * `amount`. Doing it again does nothing.
 */
export async function handOver(context: Context, deployment: Deployment, runner: string, amount: bigint, code: string) {
  const { account, publicClient, sender, log } = context;
  if (code !== confirmationCode(runner)) {
    throw new Error(`the code does not belong to ${runner}: give the address and code that \`addresses\` printed`);
  }
  const to = await checkNewOwner(publicClient, runner, [deployment.quietCover, account.address]);
  await sender.recover();
  if ((await ownerOf(context, deployment)) !== to) {
    await transfer(context, deployment, to, `hand over ${deployment.quietCover} to ${to}`);
  }
  const held = await sender.read((at) => publicClient.getBalance({ address: to, ...at }));
  if (held < amount) {
    await sender.send(`top up ${to}`, account, { to, value: amount - held }, { repeat: true });
  }
  log(`${to} owns QuietCover ${deployment.quietCover} and holds at least ${formatEther(amount)} BNB`);
}

/** As the runner: gives the contract to `to`. `wallets` are the runner's test wallets. */
export async function giveBack(context: Context, deployment: Deployment, to: string, wallets: Address[]) {
  const { account, publicClient, sender, log } = context;
  const refused = [deployment.quietCover, account.address, ...wallets];
  const owner = await checkNewOwner(publicClient, to, refused);
  await sender.recover();
  if ((await ownerOf(context, deployment)) !== account.address) {
    throw new Error(`${account.address} does not own QuietCover ${deployment.quietCover}: nothing to give back`);
  }
  await transfer(context, deployment, owner, `give back ${deployment.quietCover} to ${owner}`);
  sender.note(ownedKey(deployment), '');
  log(`${owner} owns QuietCover ${deployment.quietCover} again`);
}

/** What was spent, in wei, when today's first run began. A journal that cannot be read is dropped. */
function journalState(path: string, dayKey: string): { spent: bigint; before: bigint } {
  try {
    const journal = readJson(path) as { spent: string; notes: Record<string, string> } | undefined;
    const spent = BigInt(journal?.spent ?? 0);
    return { spent, before: BigInt(journal?.notes[dayKey] ?? spent) };
  } catch {
    console.log('::warning::the journal cannot be read, so this run starts without it');
    rmSync(path, { force: true });
    return { spent: 0n, before: 0n };
  }
}

/** A pass over the rounds or, given `giveTo`, the contract given back, with the runner's wallet. */
async function run(giveTo?: string): Promise<void> {
  // The schedule starts as soon as the workflow is there, which may be before the secret is.
  if (!process.env.RUNNER_SEED && giveTo === undefined) {
    console.log('RUNNER_SEED is not set yet: nothing to do');
    return;
  }
  const keys = runnerKeys(process.env.RUNNER_SEED);
  const temporary = requireEnv('RUNNER_TEMP');
  const journalPath = join(temporary, 'quietcover-journal', 'journal.json');
  const keysFile = join(temporary, 'quietcover-keys', 'keys.json');

  const dayKey = `spent before ${new Date().toISOString().slice(0, 10)}`;
  const state = journalState(journalPath, dayKey);
  const daily = parseEther(requireEnv('DAILY_SPEND_BNB'));
  // Giving the contract back must not be stopped by what the rounds have spent.
  const cap = giveTo === undefined ? spendingCap({ ...state, total: spendCap(), daily }) : state.spent + daily;
  const env = { ...process.env, DEPLOYER_PRIVATE_KEY: keys.owner, MAX_SPEND_BNB: formatEther(cap) };
  const context = liveContext(journalPath, env);
  context.sender.note(dayKey, String(state.before));
  const deployment = requireDeployment(deploymentPath());

  if (giveTo !== undefined) {
    const wallets = keys.wallets.map((key) => privateKeyToAccount(key).address);
    await giveBack(context, deployment, giveTo, wallets);
    return;
  }
  const zama = bscTestnetZama(context.publicClient);
  const secret = derivedSecret('quietcover visitor amounts v1', env);
  await withKeys(keysFile, keys, () => runRounds({ ...context, zama, secret, deployment, keysFile }));
  context.log(`spent so far: ${String(context.sender.spent())} wei, of ${String(cap)} allowed by now`);
}

if (import.meta.main) {
  cli(async () => {
    const [command, address = '', amount = '', code = ''] = process.argv.slice(2);
    const annotate = (line: string) => (error: unknown) => {
      console.log(`::error::${line}: see the last line`);
      throw error;
    };
    if (command === 'addresses') {
      for (const line of addressesOf(runnerKeys(process.env.RUNNER_SEED))) console.log(line);
    } else if (command === 'run') {
      await run().catch(annotate('the rounds were not all served, or none could be opened'));
    } else if (command === 'give-back') {
      await run(address).catch(annotate('the contract was not given back'));
    } else if (command === 'hand-over' && amount !== '') {
      const path = deploymentPath();
      // The deploy journal: these are the deployer's last transactions on this contract.
      const context = liveContext(`${path}.deploy-journal.json`);
      await handOver(context, requireDeployment(path), address, parseEther(amount), code);
    } else {
      throw new Error(
        'usage: node scripts/runner.ts addresses | run | give-back <address> | hand-over <address> <tBNB> <code>',
      );
    }
  });
}
