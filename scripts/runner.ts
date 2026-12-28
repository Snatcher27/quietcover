// Keeps the rounds going from GitHub Actions (.github/workflows/rounds.yml), with wallets of its own
// that are all derived from one secret, RUNNER_SEED. It does what `visitor.ts maintain 3` does.
// Run: node scripts/runner.ts addresses                the runner's seven addresses, and nothing else
//      node scripts/runner.ts run                      one pass, once it owns the contract and has money
//      node scripts/runner.ts hand-over <address> <tBNB>
//                                                      as the deployer: gives the runner the contract
// `run` takes MAX_SPEND_BNB (in all), DAILY_SPEND_BNB and RUNNER_TEMP, a folder outside the repository.
import { createHmac } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { formatEther, getAddress, parseEther, encodeFunctionData, isAddress, type Address, type Hex } from 'viem';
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
const ROUNDS_OPEN = 3;

export interface RunnerKeys {
  owner: Hex;
  wallets: Hex[];
}

/** The seed, without the spaces a phone may add. An error never quotes it. */
export function checkSeed(seed: string | undefined): string {
  const trimmed = seed?.trim() ?? '';
  if (trimmed.length < MIN_SEED || new Set(trimmed).size < MIN_DIFFERENT) {
    throw new Error(
      `RUNNER_SEED must be set to at least ${String(MIN_SEED)} characters typed at random, ` +
        `${String(MIN_DIFFERENT)} or more of them different`,
    );
  }
  return trimmed;
}

export function runnerKeys(seed: string | undefined): RunnerKeys {
  const secret = checkSeed(seed);
  const key = (label: string): Hex =>
    `0x${createHmac('sha256', secret).update(`quietcover runner v1 ${label}`).digest('hex')}`;
  return { owner: key('owner'), wallets: Array.from({ length: WALLETS }, (_, i) => key(`wallet ${String(i)}`)) };
}

export function addressesOf({ owner, wallets }: RunnerKeys): string[] {
  const address = (key: Hex) => privateKeyToAccount(key).address;
  return [
    `owner and funding: ${address(owner)}`,
    ...wallets.slice(0, WALLETS - 1).map((key, i) => `test wallet ${String(i + 1)}: ${address(key)}`),
  ];
}

/** The test wallets' keys, as the scripts read them: for their owner only, outside the repository. */
export function writeKeys(path: string, { wallets }: RunnerKeys): void {
  writeJson(path, wallets, 0o600);
}

/** What may be spent over the journal's life, with `before` of it spent when today's first run began. */
export function spendingCap(cap: { spent: bigint; before: bigint; total: bigint; daily: bigint }): bigint {
  const today = cap.before + cap.daily;
  return today < cap.total ? today : cap.total;
}

/** One pass, or a quiet line while the runner has not been set up. */
export async function runRounds(options: VisitorOptions): Promise<void> {
  const { account, publicClient, sender, deployment, log } = options;
  const owner = await sender.read((at) =>
    publicClient.readContract({
      address: deployment.quietCover,
      abi: artifact('QuietCover').abi,
      functionName: 'owner',
      ...at,
    }),
  );
  if (getAddress(owner) !== account.address) {
    log(`${account.address} does not own QuietCover ${deployment.quietCover} yet: nothing to do`);
    return;
  }
  if ((await sender.read((at) => publicClient.getBalance({ address: account.address, ...at }))) === 0n) {
    log(`${account.address} has no money yet: nothing to do`);
    return;
  }
  try {
    await maintain({ ...options, wanted: ROUNDS_OPEN });
  } catch (error) {
    // Everything was served; only no further round may be opened today.
    if (!(error instanceof DailyLimitError)) throw error;
    log(`::warning::${error.message}`);
  }
}

/** Makes `runner` the contract's owner and tops it up to `amount`. Doing it again does nothing. */
export async function handOver(context: Context, deployment: Deployment, runner: Address, amount: bigint) {
  const { account, publicClient, sender, log } = context;
  const cover = { address: deployment.quietCover, abi: artifact('QuietCover').abi } as const;
  await sender.recover();
  const owner = await sender.read((at) => publicClient.readContract({ ...cover, functionName: 'owner', ...at }));
  if (getAddress(owner) !== getAddress(runner)) {
    const data = encodeFunctionData({ abi: cover.abi, functionName: 'transferOwnership', args: [runner] });
    await sender.send(`hand over ${cover.address} to ${runner}`, account, { to: cover.address, data });
  }
  const held = await sender.read((at) => publicClient.getBalance({ address: runner, ...at }));
  if (held < amount) {
    await sender.send(`top up ${runner}`, account, { to: runner, value: amount - held }, { repeat: true });
  }
  log(`${runner} owns QuietCover ${cover.address} and holds at least ${formatEther(amount)} BNB`);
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

async function run(): Promise<void> {
  // The schedule starts as soon as the workflow is there, which may be before the secret is.
  if (!process.env.RUNNER_SEED) {
    console.log('RUNNER_SEED is not set yet: nothing to do');
    return;
  }
  const keys = runnerKeys(process.env.RUNNER_SEED);
  const temporary = requireEnv('RUNNER_TEMP');
  const journalPath = join(temporary, 'quietcover-journal', 'journal.json');
  const keysFile = join(temporary, 'quietcover-keys', 'keys.json');
  writeKeys(keysFile, keys);

  const dayKey = `spent before ${new Date().toISOString().slice(0, 10)}`;
  const state = journalState(journalPath, dayKey);
  const daily = parseEther(requireEnv('DAILY_SPEND_BNB'));
  const cap = spendingCap({ ...state, total: spendCap(), daily });
  const env = { ...process.env, DEPLOYER_PRIVATE_KEY: keys.owner, MAX_SPEND_BNB: formatEther(cap) };
  const context = liveContext(journalPath, env);
  context.sender.note(dayKey, String(state.before));

  const zama = bscTestnetZama(context.publicClient);
  const secret = derivedSecret('quietcover visitor amounts v1', env);
  const deployment = requireDeployment(deploymentPath());
  await runRounds({ ...context, zama, secret, deployment, keysFile });
  context.log(`spent so far: ${String(context.sender.spent())} wei, of ${String(cap)} allowed by now`);
}

if (import.meta.main) {
  cli(async () => {
    const [command, address = '', amount = ''] = process.argv.slice(2);
    if (command === 'addresses') {
      for (const line of addressesOf(runnerKeys(process.env.RUNNER_SEED))) console.log(line);
    } else if (command === 'run') {
      await run().catch((error: unknown) => {
        console.log('::error::the rounds were not all served, or none could be opened: see the last line');
        throw error;
      });
    } else if (command === 'hand-over' && isAddress(address) && amount !== '') {
      const path = deploymentPath();
      // The deploy journal: these are the deployer's last transactions on this contract.
      const context = liveContext(`${path}.deploy-journal.json`);
      await handOver(context, requireDeployment(path), address, parseEther(amount));
    } else {
      throw new Error('usage: node scripts/runner.ts addresses | run | hand-over <address> <tBNB>');
    }
  });
}
