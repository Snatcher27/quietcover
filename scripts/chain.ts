// What the scripts share: settings from the environment, contract artifacts, and the one way a
// transaction is sent. Sending keeps a journal, so that a run that stops can be started again
// without paying twice, and stops before the money spent would pass the cap. A live run holds the
// lock of its account, so that no two runs send from it or write one journal at the same time.
import type { ArtifactMap } from 'hardhat/types/artifacts';
import { createHmac, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { format } from 'prettier';
import {
  createPublicClient,
  formatEther,
  http,
  keccak256,
  parseAbi,
  parseEther,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type TransactionReceipt,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sendRawTransaction } from 'viem/actions';
import { bscTestnet } from 'viem/chains';

export const BSC_TESTNET = {
  chainId: 97,
  rpc: 'https://bsc-testnet.bnbchain.org',
  token: '0xbD875FBC6048461f703691793049Da082CeF9e78',
  underlying: '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC',
  chainlinkFeed: '0xEca2605f0BCF2BA5966372C99837b1F182d3D620',
} as const;

type Env = Readonly<Record<string, string | undefined>>;

export function requireEnv(name: string, env: Env = process.env): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The signing key, from the environment only. Errors never contain any part of it. */
function loadKey(env: Env): Hex {
  const key = requireEnv('DEPLOYER_PRIVATE_KEY', env).trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(key)) throw new Error('DEPLOYER_PRIVATE_KEY is not 64 hex characters');
  return `0x${key}`;
}

export function loadAccount(env: Env = process.env): PrivateKeyAccount {
  return privateKeyToAccount(loadKey(env));
}

/** A secret for the one use that `label` names. Only whoever holds the signing key can work it out. */
export function derivedSecret(label: string, env: Env = process.env): Hex {
  return `0x${createHmac('sha256', Buffer.from(loadKey(env).slice(2), 'hex'))
    .update(label)
    .digest('hex')}`;
}

/**
 * The most that may be spent, in wei, over every run that shares a journal. Each script keeps its
 * own journal, so this is not a limit for the wallet: together they may spend it once each.
 */
export function spendCap(env: Env = process.env): bigint {
  const value = requireEnv('MAX_SPEND_BNB', env);
  if (!/^\d+(\.\d{1,18})?$/.test(value)) throw new Error('MAX_SPEND_BNB must be a number of BNB, such as 0.01');
  return parseEther(value);
}

const SOURCES = {
  QuietCover: 'QuietCover',
  DemoPriceFeed: 'prices/DemoPriceFeed',
  ChainlinkSource: 'prices/ChainlinkSource',
  PublicDemoFeed: 'prices/PublicDemoFeed',
  DemoHelper: 'DemoHelper',
} as const;

/** A compiled contract. Run `npm run compile` first. */
export function artifact<Name extends keyof typeof SOURCES>(name: Name) {
  const url = new URL(`../artifacts/contracts/${SOURCES[name]}.sol/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as { abi: ArtifactMap[Name]['abi']; bytecode: Hex };
}

const toJson = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? String(v) : v), 2);

/** Replaces `path` in one step, so that a stopped run never leaves half a file. */
function replaceFile(path: string, content: string, mode: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, content, { mode });
  renameSync(`${path}.tmp`, path);
}

/** `value` as JSON, with bigints as strings. */
export function writeJson(path: string, value: unknown, mode = 0o644): void {
  replaceFile(path, `${toJson(value)}\n`, mode);
}

/** `writeJson` for a file that is committed, laid out as `npm run lint` wants it, by prettier.config.js. */
export async function writeCommittedJson(path: string, value: unknown): Promise<void> {
  replaceFile(path, await format(toJson(value), { parser: 'json', printWidth: 120 }), 0o644);
}

/** The file's content, or `undefined` if there is no file. */
export function readJson(path: string): unknown {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
}

/** A price source: QuietCover's IPriceSource. */
export const sourceAbi = parseAbi(['function read() view returns (uint256 price8, uint256 updatedAt)']);

/** The time of a block no older than the last receipt the sender has seen. */
export async function chainNow({ publicClient, sender }: { publicClient: PublicClient; sender: Sender }) {
  return Number((await sender.read((at) => publicClient.getBlock(at))).timestamp);
}

const REFUSED = /underpriced|insufficient funds|enough funds|minimum needed|gas price too low|less than block/i;
const isRefusal = (error: unknown) => REFUSED.test(String(error));
const MISSING_BLOCK =
  /header not found|block not found|block at .*could not be found|unknown block|missing trie|resource not available|block.*out of range/i;

/** One line for an error, without the request behind it, which may hold the RPC's address. */
export function describe(error: unknown): string {
  const short = (error as { shortMessage?: string } | undefined)?.shortMessage;
  return short ?? (error instanceof Error ? error.message : String(error));
}

export class SpendCapError extends Error {}

export class LockHeldError extends Error {
  override name = 'LockHeldError';
}

/** The exit code of a run that did nothing because another holds the lock: "try again later". */
const LOCK_HELD_EXIT = 75;

/** Where the locks are kept: a folder of the home that only its owner can read. */
function lockDirectory(): string {
  const home = homedir();
  // Otherwise each run would lock a folder of its own, wherever it was started.
  if (!isAbsolute(home)) throw new Error(`the home folder "${home}" is not an absolute path: set HOME`);
  const directory = join(home, '.quietcover-locks');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}

/** A file of /proc, or nothing where there is none. */
function procFile(path: string): string {
  try {
    return readFileSync(`/proc/${path}`, 'utf8').trim();
  } catch {
    return '';
  }
}

const bootId = () => procFile('sys/kernel/random/boot_id');
/** When the process started, in clock ticks since boot: field 22 of stat, after the name. */
const startTime = (pid: number) => {
  const stat = procFile(`${String(pid)}/stat`);
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? '';
};

/**
 * Whether the process that wrote `owner`, its id, boot and start time, into a lock file may still be
 * running. The id may since have gone to another process, which the other two tell apart. Where they
 * cannot be known, on systems without /proc, the id alone decides.
 */
function alive(owner: string): boolean {
  const [pid, boot, start] = owner.split(' ');
  if (!/^\d+$/.test(pid)) return false;
  try {
    process.kill(Number(pid), 0);
  } catch (error) {
    // Another user's process cannot be signalled, but it is there.
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  const differs = (then: string | undefined, now: string) => Boolean(then) && now !== '' && then !== now;
  return !differs(boot, bootId()) && !differs(start, startTime(Number(pid)));
}

/**
 * Takes the lock called `name`, or throws `LockHeldError`, and returns what releases it. A lock
 * whose process has died is taken over.
 *
 * The lock is the file with the highest number. It is taken by creating the next number, which only
 * one process can do, and the highest file is never removed: so of any number of runs that find the
 * same dead holder, one gets the lock.
 */
export function acquireLock(name: string, directory = lockDirectory()): () => void {
  const prefix = `${name}.lock.`;
  const path = (n: number) => join(directory, `${prefix}${String(n)}`);
  const numbers = () =>
    readdirSync(directory)
      .filter((file) => file.startsWith(prefix) && /^\d+$/.test(file.slice(prefix.length)))
      .map((file) => Number(file.slice(prefix.length)));
  const held = (owner: string, n: number) =>
    new LockHeldError(
      `another run (process ${owner}) holds the lock for this account. Nothing was done. ` +
        `If there is no such run, remove ${path(n)}`,
    );

  for (let attempt = 0; attempt < 10; attempt++) {
    const top = Math.max(0, ...numbers());
    if (top > 0) {
      let owner: string;
      try {
        owner = readFileSync(path(top), 'utf8');
      } catch {
        continue;
      }
      if (alive(owner)) throw held(owner.split(' ')[0], top);
    }
    const mine = top + 1;
    // Linked into place, so that nobody sees the file before it says who owns it.
    const draft = join(directory, `${name}.${randomUUID()}`);
    writeFileSync(draft, [process.pid, bootId(), startTime(process.pid)].join(' '), { mode: 0o600 });
    try {
      linkSync(draft, path(mine));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    } finally {
      rmSync(draft);
    }
    // A run that was slow to act may have taken a number that others have long passed.
    if (Math.max(...numbers()) > mine) {
      rmSync(path(mine), { force: true });
      continue;
    }
    for (const n of numbers()) if (n < mine) rmSync(path(n), { force: true });
    return () => {
      writeFileSync(path(mine), 'released');
    };
  }
  throw new LockHeldError('other runs keep taking the lock for this account. Nothing was done.');
}

export interface Call {
  /** Absent for a contract deployment. */
  to?: Address;
  data?: Hex;
  value?: bigint;
}

/** One confirmed transaction, or one other timed step, for the measurements. */
export interface LogEntry {
  name: string;
  hash?: Hex;
  from?: Address;
  gasUsed?: string;
  costWei?: string;
  seconds: number;
}

interface Step {
  from: Address;
  hash: Hex;
  raw: Hex;
  nonce: number;
  value: string;
  /** What the step counts towards the cap until its receipt is known. Zero if not counted. */
  held: string;
  counted: boolean;
  done: boolean;
}

interface Journal {
  spent: string;
  steps: Partial<Record<string, Step>>;
  notes: Partial<Record<string, string>>;
  log: LogEntry[];
  /** The latest block a receipt was in. Later reads must be at least as new. */
  block?: string;
}

export interface SenderOptions {
  publicClient: PublicClient;
  chainId: number;
  cap: bigint;
  /** Without one, nothing survives the run. */
  journalPath?: string;
  receiptTimeout?: number;
  /** How many blocks without a receipt it takes to call a used nonce another transaction's. */
  replacedAfter?: number;
  log?: (line: string) => void;
}

interface SendOptions {
  payer?: PrivateKeyAccount;
  returning?: boolean;
  gasPrice?: bigint;
  repeat?: boolean;
}

export type Sender = ReturnType<typeof createSender>;

export function createSender(options: SenderOptions) {
  const { publicClient, chainId, cap, journalPath, log = () => undefined } = options;
  const { receiptTimeout = 180_000, replacedAfter = 20 } = options;
  const journal: Journal = (journalPath ? (readJson(journalPath) as Journal | undefined) : undefined) ?? {
    spent: '0',
    steps: {},
    notes: {},
    log: [],
  };
  const save = () => {
    if (journalPath) writeJson(journalPath, journal, 0o600);
  };
  const spend = (wei: bigint) => (journal.spent = String(BigInt(journal.spent) + wei));
  let chainChecked = false;

  async function checkChain() {
    if (chainChecked) return;
    const actual = await publicClient.getChainId();
    if (actual !== chainId)
      throw new Error(`Expected chain ${String(chainId)}, but the RPC is chain ${String(actual)}`);
    chainChecked = true;
  }

  const findReceipt = (hash: Hex): Promise<TransactionReceipt | undefined> =>
    publicClient.getTransactionReceipt({ hash }).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'TransactionReceiptNotFoundError') return undefined;
      throw error;
    });

  /** Forgets a step that can never be mined, giving back what it held. */
  function drop(name: string, step: Step) {
    spend(-BigInt(step.held));
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete journal.steps[name];
    save();
  }

  const head = () => publicClient.getBlockNumber({ cacheTime: 0 });
  const pause = () => new Promise((resolve) => setTimeout(resolve, 500));

  /**
   * Answers `query` as of a block no earlier than any receipt seen, asking again while the node
   * does not have that block yet. A node may serve older state right after it serves a receipt.
   */
  async function read<T>(query: (at: { blockNumber: bigint }) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const latest = await head();
      const seen = BigInt(journal.block ?? '0');
      try {
        return await query({ blockNumber: latest > seen ? latest : seen });
      } catch (error) {
        if (attempt >= 10 || !MISSING_BLOCK.test(String(error))) throw error;
        await pause();
      }
    }
  }

  /** The receipt, looked for until `replacedAfter` more blocks have arrived, then `undefined`. */
  async function lookOverBlocks(name: string, hash: Hex): Promise<TransactionReceipt | undefined> {
    const from = await head();
    const deadline = Date.now() + receiptTimeout;
    for (;;) {
      const receipt = await findReceipt(hash);
      if (receipt) return receipt;
      if ((await head()) >= from + BigInt(replacedAfter)) return undefined;
      if (Date.now() > deadline) {
        throw new Error(
          `${name}: cannot tell whether ${hash} was mined, as no new blocks arrive. Nothing new was sent.`,
        );
      }
      await pause();
    }
  }

  /** False only if the node answers that it has no such transaction in a block. */
  const isMined = (hash: Hex) =>
    publicClient.getTransaction({ hash }).then(
      (transaction) => (transaction.blockNumber as bigint | null) !== null,
      (error: unknown) => {
        if (error instanceof Error && error.name === 'TransactionNotFoundError') return false;
        throw error;
      },
    );

  /** Broadcasts a step, as often as needed, until its receipt is known. */
  async function receiptOf(name: string, step: Step, fresh: boolean): Promise<TransactionReceipt> {
    const known = await findReceipt(step.hash);
    if (known) return known;

    if (step.done) {
      for (let attempt = 0; attempt < 5; attempt++) {
        await pause();
        const receipt = await findReceipt(step.hash);
        if (receipt) return receipt;
      }
      throw new Error(
        `${name}: ${step.hash} was confirmed earlier, but the RPC no longer returns its receipt. ` +
          'Nothing new was sent. Try another BSC_RPC.',
      );
    }

    let refused: unknown;
    try {
      await sendRawTransaction(publicClient, { serializedTransaction: step.raw });
    } catch (error) {
      // Often only "already known". The receipt decides.
      refused = error;
      // Refused the first time it was ever offered, so no node has it. Later, another node may.
      if (fresh && isRefusal(error)) {
        drop(name, step);
        throw error;
      }
    }
    let receipt: TransactionReceipt | undefined;
    try {
      receipt = await publicClient.waitForTransactionReceipt({
        hash: step.hash,
        timeout: receiptTimeout,
        pollingInterval: 500,
      });
    } catch {
      // Only a used nonce can show that this transaction will never be mined.
      if ((await publicClient.getTransactionCount({ address: step.from })) <= step.nonce) {
        const reason = isRefusal(refused) ? ` The RPC refuses it: ${describe(refused)}.` : '';
        throw new Error(
          `${name}: ${step.hash} is not mined.${reason} Nothing new was sent. Run again later; if it never ` +
            `can be mined, send any other transaction from ${step.from} to use nonce ${String(step.nonce)}.`,
        );
      }
      receipt = await lookOverBlocks(name, step.hash);
      if (!receipt && (await isMined(step.hash))) {
        throw new Error(`${name}: ${step.hash} is mined, but its receipt is not served. Nothing new was sent.`);
      }
    }
    // viem answers with the receipt of a transaction that replaced this one, if it finds it.
    if (receipt?.transactionHash !== step.hash) {
      drop(name, step);
      throw new Error(`${name}: ${step.hash} was replaced by another transaction with the same nonce`);
    }
    return receipt;
  }

  async function confirm(name: string, step: Step, started: number, fresh = false): Promise<TransactionReceipt> {
    const receipt = await receiptOf(name, step, fresh);
    if (receipt.blockNumber > BigInt(journal.block ?? '0')) journal.block = String(receipt.blockNumber);
    if (step.done) return receipt;

    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    const success = receipt.status === 'success';
    const cost = fee + (success ? BigInt(step.value) : 0n);
    if (step.counted) spend(cost - BigInt(step.held));
    const seconds = (Date.now() - started) / 1000;
    journal.log.push({
      name,
      hash: step.hash,
      from: step.from,
      gasUsed: String(receipt.gasUsed),
      costWei: String(fee),
      seconds,
    });
    log(`${name}: ${step.hash} gas ${String(receipt.gasUsed)}, ${String(seconds)} s`);
    if (!success) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete journal.steps[name];
      save();
      throw new Error(`${name}: ${step.hash} reverted`);
    }
    step.done = true;
    step.held = '0';
    save();
    return receipt;
  }

  /** Forgets a confirmed step, so that its name can be used for a new transaction. */
  function forget(name: string) {
    if (!journal.steps[name]?.done) return;
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete journal.steps[name];
    save();
  }

  /**
   * Sends the transaction called `name` and waits for its receipt. If the journal already has a step
   * of that name it is waited for, or its receipt returned, and nothing new is sent. With a `payer`,
   * `account` is first topped up to exactly what the transaction can cost, and only the top-up
   * counts towards the cap. `returning` marks money on its way back, which does not count either.
   *
   * `repeat` is for an action that may be wanted again, which the caller decides from the chain: a
   * confirmed step of this name is then history, and only a pending one is waited for.
   */
  async function send(
    name: string,
    account: PrivateKeyAccount,
    call: Call,
    { payer, returning, gasPrice: price, repeat }: SendOptions = {},
  ): Promise<TransactionReceipt> {
    const started = Date.now();
    await checkChain();
    if (repeat) forget(name);
    const existing = journal.steps[name];
    if (existing) return confirm(name, existing, started);

    const { to, data, value = 0n } = call;
    // Fails here, before anything is paid, if the transaction would revert.
    // With the price given, the node checks the balance against it and not against its own default.
    const request = { account: account.address, to, data, value };
    const estimate = await read((at) =>
      publicClient.estimateGas({ ...request, ...at, ...(price === undefined ? {} : { gasPrice: price }) }),
    );
    // Contract code may use more than estimated when it is mined. A payment to a wallet costs
    // exactly 21,000, though some nodes estimate more, and a sweep must leave nothing over.
    const gas = data ? (estimate * 5n) / 4n : 21_000n;
    const gasPrice = price ?? (await publicClient.getGasPrice());
    const cost = gas * gasPrice + value;
    const counted = !payer && !returning;
    const spent = BigInt(journal.spent);
    if (counted && spent + cost > cap) {
      throw new SpendCapError(
        `${name} may cost ${formatEther(cost)} BNB and ${formatEther(spent)} is already spent: ` +
          `that is over MAX_SPEND_BNB ${formatEther(cap)}`,
      );
    }
    if (payer) {
      const balance = await read((at) => publicClient.getBalance({ address: account.address, ...at }));
      if (balance < cost) {
        await send(`fund:${name}`, payer, { to: account.address, value: cost - balance }, { repeat: true });
      }
    }
    // Never lower than after the latest receipt seen, which a lagging node may not count yet.
    const nonce = Math.max(
      await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' }),
      await read((at) => publicClient.getTransactionCount({ address: account.address, ...at })),
    );
    const raw = await account.signTransaction({ chainId, type: 'legacy', to, data, value, gas, gasPrice, nonce });
    const step: Step = {
      from: account.address,
      hash: keccak256(raw),
      raw,
      nonce,
      value: String(value),
      held: String(counted ? cost : 0n),
      counted,
      done: false,
    };
    journal.steps[name] = step;
    spend(BigInt(step.held));
    save();
    return confirm(name, step, started, true);
  }

  return {
    send,
    read,
    forget,
    /** Confirms every step a stopped run left pending, so that the chain can be trusted again. */
    async recover() {
      for (const [name, step] of Object.entries(journal.steps)) {
        if (!step || step.done) continue;
        await checkChain();
        try {
          await confirm(name, step, Date.now());
        } catch (error) {
          // Reverted or replaced steps are gone from the journal, and will be decided afresh.
          if (journal.steps[name]) throw error;
          log(describe(error));
        }
      }
    },
    /** Spent and held so far, in wei. */
    spent: () => BigInt(journal.spent),
    /** What the cap still allows, in wei. */
    remaining: () => cap - BigInt(journal.spent),
    /** A value kept across runs. */
    note(key: string, value?: string): string | undefined {
      if (value !== undefined) {
        journal.notes[key] = value;
        save();
      }
      return journal.notes[key];
    },
    /** Records how long something other than a transaction took. */
    async timed<T>(name: string, work: () => Promise<T>): Promise<T> {
      const started = Date.now();
      const result = await work();
      const seconds = (Date.now() - started) / 1000;
      journal.log.push({ name, seconds });
      log(`${name}: ${String(seconds)} s`);
      save();
      return result;
    },
    entries: (): readonly LogEntry[] => journal.log,
  };
}

/**
 * The clients of a live run on BSC testnet, from the environment. Takes the account's lock, which is
 * held until the process ends.
 */
export function liveContext(journalPath: string, env: Env = process.env) {
  const account = loadAccount(env);
  const cap = spendCap(env);
  // Before the journal is read: another run may be writing it.
  process.on('exit', acquireLock(`quietcover-${String(BSC_TESTNET.chainId)}-${account.address.toLowerCase()}`));
  const publicClient: PublicClient = createPublicClient({
    chain: bscTestnet,
    transport: http(env.BSC_RPC ?? BSC_TESTNET.rpc),
  });
  const log = (line: string) => {
    console.log(line);
  };
  const sender = createSender({ publicClient, chainId: BSC_TESTNET.chainId, cap, journalPath, log });
  return { account, publicClient, sender, log };
}

export type Context = ReturnType<typeof liveContext>;

/**
 * Runs a command-line entry point: a failure is one line, without a stack or any secret. The process
 * is then ended, as Zama's SDK leaves handles open that would keep it running.
 */
export function cli(main: () => Promise<void>): void {
  main()
    .catch((error: unknown) => {
      const short = (error as { shortMessage?: string }).shortMessage;
      console.error(short ?? (error instanceof Error ? error.message : String(error)));
      process.exitCode = error instanceof LockHeldError ? LOCK_HELD_EXIT : 1;
    })
    // Written output is flushed before the process ends.
    .finally(() => process.stdout.write('', () => process.exit()));
}
