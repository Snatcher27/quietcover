// A full run on BSC testnet with freshly generated wallets: a round that triggers and one that does
// not, every payout checked against a clear model. Safe to run again after a failure.
// Run: node scripts/rehearsal.ts          (needs REHEARSAL_KEYS_FILE, outside the repository)
//      node scripts/rehearsal.ts sweep    return the wallets' leftover tBNB to the main wallet
import { existsSync, realpathSync, writeFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFunctionData, parseAbi, type Address, type Hex, type PrivateKeyAccount } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import {
  artifact,
  chainNow,
  cli,
  describe,
  liveContext,
  readJson,
  requireEnv,
  SpendCapError,
  writeJson,
  type Context,
  type LogEntry,
} from './chain.ts';
import {
  createRound,
  deploymentPath,
  PEG,
  requireDeployment,
  setDemoPrice,
  UNIT,
  type Deployment,
  type RoundPlan,
} from './deploy.ts';
import {
  checkJoinPrice,
  nextAction,
  performAction,
  PHASE,
  readPrice,
  readRound,
  sleep,
  within,
  type KeeperContext,
} from './keeper.ts';
import { bscTestnetZama, type Zama } from './zama.ts';

type Role = 'buyer' | 'investor' | 'short';

export interface Participant {
  role: Role;
  /** Cover asked for, or capital given. */
  amount: bigint;
  account: PrivateKeyAccount;
}

/** Task 6's figures, and one wallet that holds 1 token but asks for cover costing 20. */
const CAST: readonly (readonly [Role, bigint])[] = [
  ['buyer', 500n],
  ['buyer', 300n],
  ['buyer', 200n],
  ['investor', 5_000n],
  ['investor', 3_000n],
  ['investor', 2_000n],
  ['short', 1_000n],
];
const SHORT_HOLDS = UNIT;
const RATE_BPS = 200n;
const ONE = 1n << 14n;
/** An untriggered round's gain keeps this many more bits: the most with RATE_BPS x 2^bits <= 10,000. */
const GAIN_BITS = 5n;
const LOW_PRICE = 90_000_000n;
const POLL = 10;

/**
 * Round 0 triggers, and is closed as soon as all seven fill it. Round 1 runs to expiry, with a long
 * timer so that few readings are needed.
 */
const ROUNDS: readonly (RoundPlan & { triggers: boolean })[] = [
  {
    triggers: true,
    join: 480,
    term: 600,
    lowFor: 90,
    maxGap: 75,
    maxAge: 86_400,
    maxParticipants: CAST.length,
    closeWhenFull: true,
  },
  {
    triggers: false,
    join: 480,
    term: 600,
    lowFor: 290,
    maxGap: 280,
    maxAge: 86_400,
    maxParticipants: 8,
    closeWhenFull: true,
  },
];

const tokenAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function wrap(address to, uint256 amount) returns (bytes32)',
  'function confidentialBalanceOf(address owner) view returns (bytes32)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
]);

export interface ParticipantReport {
  role: Role;
  address: Address;
  amount: string;
  paid: string;
  expected: string;
  payout: string;
  balanceBefore: string;
  balanceAfter: string;
}

export interface RoundReport {
  id: number;
  triggered: boolean;
  participants: ParticipantReport[];
}

export interface Report {
  contracts: Deployment;
  rounds: RoundReport[];
  steps: readonly LogEntry[];
  /** What left the main wallet, in wei: its own gas and the wallets' top-ups. */
  spentWei: string;
}

export interface RehearsalOptions extends Context {
  zama: Zama;
  deployment: Deployment;
  keysFile: string;
  reportPath: string;
  sleep: (seconds: number) => Promise<unknown>;
  decryptSeconds?: number;
}

const REPOSITORY = realpathSync(fileURLToPath(new URL('..', import.meta.url)));

/** The keys in `path`. An error never quotes the file, which may hold keys even when damaged. */
function readKeys(path: string): Hex[] {
  let keys: unknown;
  try {
    keys = readJson(path);
  } catch {
    keys = undefined;
  }
  const isKey = (key: unknown) => typeof key === 'string' && /^0x[0-9a-fA-F]{64}$/.test(key);
  if (!Array.isArray(keys) || keys.length !== CAST.length || !keys.every(isKey)) {
    throw new Error(`${path} does not hold ${String(CAST.length)} keys`);
  }
  return keys as Hex[];
}

/**
 * The generated wallets, from `keysFile`, which must be outside the repository. It is created, with
 * its keys and readable by its owner only, before anything is sent to any of them.
 */
export function loadParticipants(keysFile: string): Participant[] {
  const path = resolve(keysFile);
  const inside = relative(REPOSITORY, join(realpathSync(dirname(path)), basename(path)));
  if (!inside.startsWith('..') && !isAbsolute(inside)) {
    throw new Error('REHEARSAL_KEYS_FILE must be outside the repository');
  }
  if (!existsSync(path)) {
    const keys = CAST.map(() => generatePrivateKey());
    writeFileSync(path, `${JSON.stringify(keys)}\n`, { mode: 0o600, flag: 'wx' });
  }
  if ((statSync(path).mode & 0o077) !== 0) {
    throw new Error(`${path} can be read by others: run chmod 600 ${path}`);
  }
  const keys = readKeys(path);
  return CAST.map(([role, amount], i) => ({ role, amount: amount * UNIT, account: privateKeyToAccount(keys[i]) }));
}

/** What a participant pays to join. */
function charge({ role, amount }: Participant): bigint {
  return role === 'investor' ? amount : (amount * RATE_BPS + 9_999n) / 10_000n;
}

/** What each participant paid and must get back, computed in the clear. */
function model(participants: Participant[], triggered: boolean) {
  const paid = participants.map((p) => (p.role === 'short' ? 0n : charge(p)));
  const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
  const of = (role: Role) => participants.filter((p) => p.role === role);
  const capital = sum(of('investor').map((p) => p.amount));
  const asked = sum(of('buyer').map((p) => p.amount));
  const premiums = sum(of('buyer').map(charge));
  const fill = asked > capital ? (capital * ONE) / asked : ONE;
  const owed = triggered ? (asked * fill) / ONE : 0n;
  const kept = (premiums * fill) / ONE;
  const payRate = ((capital + kept - owed) * ONE) / capital;
  const gain = ((kept << GAIN_BITS) * ONE) / capital;
  const payouts = participants.map((p, i) => {
    if (p.role === 'short') return 0n;
    if (p.role === 'investor') {
      return triggered ? (p.amount * payRate) / ONE : p.amount + (p.amount * gain) / (ONE << GAIN_BITS);
    }
    return (paid[i] * (ONE - fill)) / ONE + (triggered ? (p.amount * fill) / ONE : 0n);
  });
  return { paid, payouts };
}

/** What Task 6 computed for the same amounts, in whole tokens, in the order of CAST. */
const FIGURES = {
  triggered: [500n, 300n, 200n, 4_510n, 2_706n, 1_804n, 0n],
  untriggered: [0n, 0n, 0n, 5_010n, 3_006n, 2_004n, 0n],
};

/**
 * Checks what was really paid out without using the contract's formula: no more than was paid in,
 * and each figure short of Task 6's by no more than one step of the fill and pay rates, or for an
 * investor in an untriggered round one step of the much finer gain.
 */
export function checkPayouts(
  participants: Participant[],
  triggered: boolean,
  paid: readonly bigint[],
  payouts: readonly bigint[],
): void {
  const sum = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);
  if (sum(payouts) > sum(paid)) {
    throw new Error(`${String(sum(payouts))} was paid out, more than was paid in (${String(sum(paid))})`);
  }
  const figures = FIGURES[triggered ? 'triggered' : 'untriggered'];
  for (const [i, { account, amount, role }] of participants.entries()) {
    const below = figures[i] * UNIT - payouts[i];
    const step = !triggered && role === 'investor' ? ONE << GAIN_BITS : ONE;
    if (below < 0n || below > amount / step + 1n) {
      throw new Error(`${account.address} received ${String(payouts[i])}, expected about ${String(figures[i] * UNIT)}`);
    }
  }
}

export interface WalletOptions extends Context {
  zama: Zama;
  cover: Address;
  token: Address;
  underlying: Address;
  sleep: (seconds: number) => Promise<unknown>;
  /** How long to wait for a private decryption before asking again. */
  decryptSeconds?: number;
  /** How long to wait for an encryption, the first of which downloads Zama's public key. */
  encryptSeconds?: number;
}

const DECRYPT_SECONDS = 60;
const ENCRYPT_SECONDS = 180;

interface JoinSteps {
  fund?: (waiting: readonly Participant[]) => Promise<void>;
  beforeSend?: (who: Participant) => Promise<void>;
}

/** What the test wallets do: hold private test money and join rounds. */
export function testWallets(options: WalletOptions) {
  const { sender, publicClient, account: main, zama, cover, token, underlying } = options;
  const { abi: coverAbi } = artifact('QuietCover');

  /** Sends from `from`, topped up by the main wallet if it is another. Callers check the chain first. */
  async function send(name: string, from: PrivateKeyAccount, to: Address, data: Hex) {
    await sender.send(name, from, { to, data }, { repeat: true, ...(from === main ? {} : { payer: main }) });
  }

  /**
   * The SDK checks permission with reads of its own, which may still be from before the receipt
   * that granted it. So a refusal is asked again, a few times.
   */
  async function decrypt(handle: Hex, contract: Address, account: PrivateKeyAccount): Promise<bigint> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await within(options.decryptSeconds ?? DECRYPT_SECONDS, zama.decrypt64(handle, contract, account));
      } catch (error) {
        const { name } = error as Error;
        if (attempt >= 5 || (name !== 'AclUserDecryptionError' && name !== 'TimeoutError')) throw error;
        await options.sleep(3);
      }
    }
  }

  const balanceOf = async ({ account }: Participant) =>
    decrypt(
      await sender.read((at) =>
        publicClient.readContract({
          address: token,
          abi: tokenAbi,
          functionName: 'confidentialBalanceOf',
          args: [account.address],
          ...at,
        }),
      ),
      token,
      account,
    );

  /**
   * Wraps test money for whoever lacks what joining takes, and makes the contract operator. With
   * `rounds` above 1, a wallet that runs short is given that many times what joining takes, however
   * much it still holds: what is wrapped is public, and then says nothing about what was spent.
   */
  async function prepare(waiting: readonly Participant[], rounds = 1n) {
    const wanted: { who: Participant; amount: bigint }[] = [];
    for (const who of waiting) {
      const target = who.role === 'short' ? SHORT_HOLDS : charge(who);
      const held = await balanceOf(who);
      if (held < target) wanted.push({ who, amount: rounds > 1n ? target * rounds : target - held });
    }
    const total = wanted.reduce((a, b) => a + b.amount, 0n);
    if (total > 0n) {
      const read = { address: underlying, abi: tokenAbi } as const;
      const held = await sender.read((at) =>
        publicClient.readContract({ ...read, functionName: 'balanceOf', args: [main.address], ...at }),
      );
      if (held < total) {
        const args = [main.address, total - held] as const;
        const data = encodeFunctionData({ abi: tokenAbi, functionName: 'mint', args });
        await send('mint test money', main, underlying, data);
      }
      const allowed = await sender.read((at) =>
        publicClient.readContract({ ...read, functionName: 'allowance', args: [main.address, token], ...at }),
      );
      if (allowed < total) {
        const data = encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [token, total] });
        await send('approve test money', main, underlying, data);
      }
      for (const { who, amount } of wanted) {
        const args = [who.account.address, amount] as const;
        const data = encodeFunctionData({ abi: tokenAbi, functionName: 'wrap', args });
        await send(`wrap for ${who.account.address}`, main, token, data);
      }
    }
    for (const { account } of waiting) {
      const operator = await sender.read((at) =>
        publicClient.readContract({
          address: token,
          abi: tokenAbi,
          functionName: 'isOperator',
          args: [account.address, cover],
          ...at,
        }),
      );
      if (!operator) {
        // Far enough for any rehearsal. These wallets hold only test money.
        const until = (await chainNow(options)) + 30 * 24 * 3600;
        const data = encodeFunctionData({ abi: tokenAbi, functionName: 'setOperator', args: [cover, until] });
        await send(`set operator for ${account.address}`, account, token, data);
      }
    }
  }

  const position = (id: bigint, { account }: Pick<Participant, 'account'>) =>
    sender.read((at) =>
      publicClient.readContract({
        address: cover,
        abi: coverAbi,
        functionName: 'getPosition',
        args: [id, account.address],
        ...at,
      }),
    );

  const missing = async (id: bigint, participants: readonly Participant[]) => {
    const joined = await Promise.all(participants.map(async (who) => (await position(id, who))[3]));
    return participants.filter((_, i) => !joined[i]);
  };

  /**
   * Joins whoever of `participants` has not, if the round is still open. `fund` sees to their money
   * first, and `beforeSend` is called just before each of them joins. Stops with a JoinPriceError,
   * sending nothing more, while the price lets nobody join.
   */
  async function joinRound(
    id: bigint,
    participants: readonly Participant[],
    { fund = prepare, beforeSend }: JoinSteps = {},
  ) {
    const waiting = await missing(id, participants);
    if (waiting.length === 0) return;
    const round = await readRound(options, id);
    if (round.phase !== PHASE.joining) return;
    const checkPrice = () => checkJoinPrice(options, round, `round ${String(id)}`);
    await checkPrice();
    await fund(waiting);
    for (const who of waiting) {
      const { address } = who.account;
      const input = await sender.timed(`encrypt join of ${address}`, () => {
        const encrypted = zama.encryptJoin(cover, address, who.role !== 'investor', who.amount);
        return within(options.encryptSeconds ?? ENCRYPT_SECONDS, encrypted, 'encryption');
      });
      await beforeSend?.(who);
      // A drop can begin at any time, and a join sent into one is paid for and refused.
      await checkPrice();
      const args = [id, input.side, input.amount, input.proof] as const;
      const data = encodeFunctionData({ abi: coverAbi, functionName: 'join', args });
      await send(`join round ${String(id)} as ${address}`, who.account, cover, data);
    }
  }

  return { send, decrypt, balanceOf, prepare, position, missing, joinRound };
}

export async function rehearse(options: RehearsalOptions): Promise<Report> {
  const { sender, publicClient, deployment, keysFile, reportPath, log } = options;
  const { quietCover: cover, token, underlying, demoFeed } = deployment;
  const { abi: coverAbi } = artifact('QuietCover');
  const participants = loadParticipants(keysFile);
  const context: KeeperContext = { ...options, cover };
  // Its notes and steps are about one contract, and would be false or dangerous for another.
  const owner = sender.note('deployment') ?? sender.note('deployment', cover);
  if (owner !== cover) {
    throw new Error(
      `The journal beside the keys file belongs to QuietCover ${String(owner)}, not ${cover}. ` +
        'Move it aside to rehearse again with the same wallets.',
    );
  }
  await sender.recover();

  const wallets = testWallets({ ...options, cover, token, underlying });
  const { send, decrypt, balanceOf, prepare, position, missing, joinRound } = wallets;

  /** The note of what a wallet held just before it joined a round. */
  const beforeJoin = (id: bigint, address: Address) => `balance of ${address} before joining round ${String(id)}`;

  const unusable = (id: bigint) => `round ${String(id)} is not to be used again`;

  /**
   * The id of the round for part `index`: the one noted by an earlier run, unless it was cancelled
   * or closed before everyone had joined, in which case a new one.
   */
  async function roundFor(index: number): Promise<bigint> {
    for (let attempt = 0; ; attempt++) {
      const key = `round ${String(index)} attempt ${String(attempt)}`;
      const noted = sender.note(key);
      if (noted === undefined) {
        // Money and approvals first: joining has a deadline once the round exists.
        await prepare(participants);
        await setDemoPrice(context, demoFeed, PEG);
        const step = `create rehearsal ${key} of ${cover}`;
        const id = await createRound(context, cover, demoFeed, ROUNDS[index], step);
        sender.note(key, String(id));
        return BigInt(id);
      }
      const id = BigInt(noted);
      if (sender.note(unusable(id))) continue;
      const round = await readRound(context, id);
      const late = async () =>
        (round.phase > PHASE.joining || (await chainNow(context)) >= round.cutoff) &&
        (await missing(id, participants)).length > 0;
      if (round.phase !== PHASE.cancelled && !(await late())) return id;
      log(`round ${noted} cannot be used any more, opening another`);
    }
  }

  /** That each wallet's balance fell by what it should pay, and by nothing more. */
  async function checkCharges(id: bigint) {
    for (const who of participants) {
      const { address } = who.account;
      const before = sender.note(beforeJoin(id, address));
      const checked = `charge of ${address} in round ${String(id)} is checked`;
      if (before === undefined || sender.note(checked)) continue;
      const [, , , joined, collected] = await position(id, who);
      if (!joined || collected) continue;
      const fell = BigInt(before) - (await balanceOf(who));
      // The short wallet cannot pay, so the token moves nothing.
      const due = who.role === 'short' ? 0n : charge(who);
      if (fell !== due) {
        throw new Error(`${address} was charged ${String(fell)}, not ${String(due)}`);
      }
      sender.note(checked, 'yes');
    }
  }

  /** Does what the keeper would until the round is settled, dropping the price once if asked. */
  async function drive(id: bigint, triggers: boolean) {
    let failures = 0;
    for (;;) {
      const round = await readRound(context, id);
      if (round.phase === PHASE.settled) return;
      if (round.phase === PHASE.cancelled) throw new Error(`round ${String(id)} was cancelled: run again`);
      try {
        if (round.phase === PHASE.active && triggers && (await chainNow(context)) < round.expiry) {
          const [price] = await readPrice(context, round);
          if (price.price8 !== LOW_PRICE) await setDemoPrice(context, demoFeed, LOW_PRICE);
        }
        if (round.phase === PHASE.triggered) await setDemoPrice(context, demoFeed, PEG);
        const price = round.phase === PHASE.active ? await readPrice(context, round) : [];
        const action = nextAction(round, await chainNow(context), price);
        if (action) await performAction(context, id, action);
        failures = 0;
      } catch (error) {
        // A decryption that is not ready yet, or a passing RPC fault. Not the spending cap.
        if (error instanceof SpendCapError || ++failures > 30) throw error;
        log(describe(error));
      }
      await options.sleep(POLL);
    }
  }

  async function collectRound(id: bigint, triggered: boolean): Promise<ParticipantReport[]> {
    const { paid, payouts } = model(participants, triggered);
    const reports: ParticipantReport[] = [];
    for (const [i, who] of participants.entries()) {
      const { address } = who.account;
      const [paidHandle, , , joined, collected] = await position(id, who);
      if (!joined) throw new Error(`${address} is not in round ${String(id)}`);
      const actuallyPaid = await decrypt(paidHandle, cover, who.account);
      // Noted before collecting, so that a later run can still check the change.
      const key = `balance of ${address} before round ${String(id)}`;
      const before = BigInt(sender.note(key) ?? sender.note(key, String(await balanceOf(who))) ?? 0);
      if (!collected) {
        const data = encodeFunctionData({ abi: coverAbi, functionName: 'collect', args: [id] });
        await send(`collect round ${String(id)} as ${address}`, who.account, cover, data);
      }
      const handle = await sender.read((at) =>
        publicClient.readContract({
          address: cover,
          abi: coverAbi,
          functionName: 'lastPayout',
          args: [id, address],
          ...at,
        }),
      );
      const payout = await decrypt(handle, cover, who.account);
      const after = await balanceOf(who);
      const report: ParticipantReport = {
        role: who.role,
        address,
        amount: String(who.amount),
        paid: String(actuallyPaid),
        expected: String(payouts[i]),
        payout: String(payout),
        balanceBefore: String(before),
        balanceAfter: String(after),
      };
      if (actuallyPaid !== paid[i] || payout !== payouts[i] || after - before !== payout) {
        throw new Error(`round ${String(id)} does not match the model: ${JSON.stringify(report)}`);
      }
      log(`round ${String(id)}: ${who.role} ${address} paid ${report.paid}, received ${report.payout}`);
      reports.push(report);
    }
    checkPayouts(
      participants,
      triggered,
      reports.map((report) => BigInt(report.paid)),
      reports.map((report) => BigInt(report.payout)),
    );
    return reports;
  }

  const rounds: RoundReport[] = [];
  for (const [index, plan] of ROUNDS.entries()) {
    // A part checked by an earlier run is not looked at again: balances have moved on since.
    const key = `result of part ${String(index)}`;
    let result = sender.note(key);
    if (result === undefined) {
      const id = await roundFor(index);
      // A run that stopped may have left the demo price low, or old, and then nobody could join.
      if ((await readRound(context, id)).phase === PHASE.joining) await setDemoPrice(context, demoFeed, PEG);
      // Noted now, so that the charge can be checked against the wallet itself.
      await joinRound(id, participants, {
        beforeSend: async (who) => {
          sender.note(beforeJoin(id, who.account.address), String(await balanceOf(who)));
        },
      });
      await checkCharges(id);
      await drive(id, plan.triggers);
      const { triggered } = await readRound(context, id);
      const report = { id: Number(id), triggered, participants: await collectRound(id, triggered) };
      if (triggered !== plan.triggers) {
        // Otherwise every later run would find this round and stop here again.
        sender.note(unusable(id), 'yes');
        throw new Error(`round ${String(id)} triggered = ${String(triggered)}: paid out correctly, but not as planned`);
      }
      result = sender.note(key, JSON.stringify(report)) ?? '';
    }
    rounds.push(JSON.parse(result) as RoundReport);
  }
  await setDemoPrice(context, demoFeed, PEG);

  const report: Report = { contracts: deployment, rounds, steps: sender.entries(), spentWei: String(sender.spent()) };
  writeJson(reportPath, report);
  return report;
}

/** Sends everything the generated wallets still hold, less the fee, back to the main wallet. */
export async function sweep({ sender, publicClient, account, keysFile }: Context & { keysFile: string }) {
  if (!existsSync(keysFile)) throw new Error(`${keysFile} does not exist`);
  await sender.recover();
  for (const who of loadParticipants(keysFile)) {
    const { address } = who.account;
    const balance = await sender.read((at) => publicClient.getBalance({ address, ...at }));
    // The same price for the sum and for the transaction, so that nothing is left over.
    const gasPrice = await publicClient.getGasPrice();
    const fee = 21_000n * gasPrice;
    if (balance <= fee) continue;
    const name = `sweep ${address}`;
    const call = { to: account.address, value: balance - fee };
    await sender.send(name, who.account, call, { returning: true, gasPrice, repeat: true });
  }
}

if (import.meta.main) {
  cli(async () => {
    const [command] = process.argv.slice(2);
    const keysFile = requireEnv('REHEARSAL_KEYS_FILE');
    // The journal sits beside the keys, outside the repository.
    const context = liveContext(`${resolve(keysFile)}.journal.json`);
    if (command === 'sweep') {
      await sweep({ ...context, keysFile });
    } else if (command) {
      throw new Error(`unknown command ${command}`);
    } else {
      const reportPath =
        process.env.REHEARSAL_REPORT ?? fileURLToPath(new URL('../docs/rehearsal.json', import.meta.url));
      const deployment = requireDeployment(deploymentPath());
      const zama = bscTestnetZama(context.publicClient);
      await rehearse({ ...context, zama, deployment, keysFile, reportPath, sleep });
    }
  });
}
