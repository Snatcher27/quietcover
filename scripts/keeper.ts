// Moves rounds forward: closes joining, finishes closing, reads the price and settles.
// Run: node scripts/keeper.ts            (keeps running)
//      node scripts/keeper.ts once       does what is due and exits, with 1 if any of it failed
//      node scripts/keeper.ts cancel-stuck <round id>
import { encodeFunctionData, parseAbi, type Address, type ContractFunctionArgs, type Hex } from 'viem';

import { artifact, chainNow, cli, describe, liveContext, sourceAbi, SpendCapError, type Context } from './chain.ts';
import { deploymentPath, requireDeployment } from './deploy.ts';
import { bscTestnetZama, type Zama } from './zama.ts';

export const PHASE = { joining: 0, closing: 1, active: 2, triggered: 3, cancelled: 4, settled: 5 } as const;

export type Action = 'close' | 'finish' | 'observe' | 'settle';

export interface RoundState {
  phase: number;
  cutoff: number;
  expiry: number;
  lowFor: number;
  maxGap: number;
  triggerPrice8: bigint;
  participants: number;
  maxParticipants: number;
  closeWhenFull: boolean;
  lowSince: number;
  lastReading: number;
}

export interface SourcePrice {
  price8: bigint;
  updatedAt: number;
  maxAge: number;
}

const DECRYPT_SECONDS = 30;
/** As QuietCover: how far ahead of the block a price's time may be. */
const MAX_AHEAD = 60;

/**
 * What a round needs now, at chain time `now`, with `price` from each of its sources. Cancelling a
 * stuck round is never chosen here: it is a separate command. Without `idleReadings`, no reading is
 * taken that would change nothing: a price above the trigger with no timer running.
 */
export function nextAction(
  round: RoundState,
  now: number,
  price: readonly SourcePrice[],
  { idleReadings = true }: { idleReadings?: boolean } = {},
): Action | null {
  switch (round.phase) {
    case PHASE.joining: {
      const full = round.closeWhenFull && round.participants === round.maxParticipants;
      return now >= round.cutoff || full ? 'close' : null;
    }
    case PHASE.closing:
      return 'finish';
    case PHASE.triggered:
      return 'settle';
    case PHASE.active:
      return now >= round.expiry ? 'settle' : readingDue(round, now, price, idleReadings) ? 'observe' : null;
    default:
      return null;
  }
}

/** Whether every source gives a price that QuietCover would take at `now`. */
function readable(price: readonly SourcePrice[], now: number): boolean {
  return (
    price.length > 0 &&
    price.every(
      (p) => p.price8 > 0n && p.updatedAt > 0 && p.updatedAt <= now + MAX_AHEAD && now - p.updatedAt <= p.maxAge,
    )
  );
}

function readingDue(round: RoundState, now: number, price: readonly SourcePrice[], idle: boolean): boolean {
  if (!readable(price, now)) return false;
  const low = price.every((p) => p.price8 <= round.triggerPrice8);
  if (!idle && !low && round.lowSince === 0) return false;
  if (round.lastReading === 0) return true;
  // Start the timer, or clear it, as soon as the price crosses the trigger.
  if (low !== (round.lowSince !== 0)) return true;
  if (low && now >= round.lowSince + round.lowFor) return true;
  // Half the allowed gap leaves room for the transaction to be mined.
  return now - round.lastReading >= Math.floor(round.maxGap / 2);
}

export interface KeeperContext extends Context {
  cover: Address;
  zama: Zama;
  /** How long to wait for a public decryption, which took 7.4 s when measured live. */
  decryptSeconds?: number;
  /** Whether to read the price of an active round when nothing hangs on it. True if not given. */
  idleReadings?: boolean;
}

export async function readRound(context: Pick<KeeperContext, 'publicClient' | 'sender' | 'cover'>, id: bigint) {
  const [terms, phase, participants, lowSince, lastReading, triggered] = await context.sender.read((at) =>
    context.publicClient.readContract({
      address: context.cover,
      abi: artifact('QuietCover').abi,
      functionName: 'getRound',
      args: [id],
      ...at,
    }),
  );
  return { ...terms, phase, participants, lowSince, lastReading, triggered };
}

/** The price of each source. One that cannot be read counts as having none. */
export async function readPrice(
  { publicClient, sender }: Pick<Context, 'publicClient' | 'sender'>,
  round: Pick<Awaited<ReturnType<typeof readRound>>, 'sources' | 'maxAges'>,
): Promise<SourcePrice[]> {
  return Promise.all(
    round.sources.map(async (address, i) => {
      const maxAge = round.maxAges[i];
      try {
        const [price8, updatedAt] = await sender.read((at) =>
          publicClient.readContract({ address, abi: sourceAbi, functionName: 'read', ...at }),
        );
        return { price8, updatedAt: Number(updatedAt), maxAge };
      } catch {
        return { price8: 0n, updatedAt: 0, maxAge };
      }
    }),
  );
}

export class JoinPriceError extends Error {
  override name = 'JoinPriceError';
}

/** There is no price to go by: it is stale or cannot be read. */
export class NoPriceError extends JoinPriceError {
  override name = 'NoPriceError';
}

const dollars = (price8: bigint) => `$${(Number(price8) / 1e8).toFixed(2)}`;
const dropAbi = parseAbi(['function droppedUntil() view returns (uint256)']);

/**
 * Stops, saying why, while QuietCover would refuse every join of a round with these sources: the
 * price of one is at or below the join price, or cannot be used.
 */
export async function checkJoinPrice(
  context: Pick<Context, 'publicClient' | 'sender'>,
  round: Pick<Awaited<ReturnType<typeof readRound>>, 'sources' | 'maxAges' | 'joinPrice8'>,
  what: string,
): Promise<void> {
  const prices = await readPrice(context, round);
  const now = await chainNow(context);
  for (const [i, price] of prices.entries()) {
    const source = round.sources[i];
    if (!readable([price], now)) {
      throw new NoPriceError(`${what}: nobody can join, as the price of ${source} is stale or unreadable`);
    }
    if (price.price8 > round.joinPrice8) continue;
    // Only the demo feed that anyone can lower says when its drop ends.
    const until = await context.sender
      .read((at) =>
        context.publicClient.readContract({ address: source, abi: dropAbi, functionName: 'droppedUntil', ...at }),
      )
      .then(Number, () => 0);
    const ends = until > now ? `. A drop of the demo price ends at ${new Date(until * 1000).toISOString()}` : '';
    throw new JoinPriceError(
      `${what}: nobody can join while the price is at or below ${dollars(round.joinPrice8)}, and it is ` +
        `${dollars(price.price8)}${ends}: run again ${ends ? 'after that' : 'once it has recovered'}`,
    );
  }
}

type CoverCall = ContractFunctionArgs<ReturnType<typeof artifact<'QuietCover'>>['abi'], 'nonpayable'>;

/** The call an action needs. Finishing needs the public decryption of the round's yes/no. */
async function callFor(context: KeeperContext, id: bigint, action: Action) {
  const { abi } = artifact('QuietCover');
  switch (action) {
    case 'close':
      return encodeFunctionData({ abi, functionName: 'closeJoining', args: [id] });
    case 'observe':
      return encodeFunctionData({ abi, functionName: 'observe', args: [id] });
    case 'settle':
      return encodeFunctionData({ abi, functionName: 'settle', args: [id] });
    case 'finish': {
      const handle = await context.sender.read((at) =>
        context.publicClient.readContract({
          address: context.cover,
          abi,
          functionName: 'enoughHandle',
          args: [id],
          ...at,
        }),
      );
      const { cleartexts, proof } = await context.sender.timed(`decrypt yes/no of round ${String(id)}`, () =>
        within(context.decryptSeconds ?? DECRYPT_SECONDS, context.zama.publicDecryptBool(handle)),
      );
      const args: CoverCall = [id, cleartexts, proof];
      return encodeFunctionData({ abi, functionName: 'finishClosing', args });
    }
  }
}

/** `work`, or an error once `seconds` have passed. */
export async function within<T>(seconds: number, work: Promise<T>, what = 'decryption'): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${what} gave no answer within ${String(seconds)} s`);
      error.name = 'TimeoutError';
      reject(error);
    }, seconds * 1000);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function sendAction(context: KeeperContext, id: bigint, action: Action, data: Hex) {
  const name = `${action} round ${String(id)} of ${context.cover}`;
  return context.sender.send(name, context.account, { to: context.cover, data }, { repeat: true });
}

/**
 * Sends one action. While it is unconfirmed, asking again waits for the same transaction and sends
 * nothing new.
 */
export async function performAction(context: KeeperContext, id: bigint, action: Action) {
  return sendAction(context, id, action, await callFor(context, id, action));
}

/** What the keeper carries from one tick to the next. */
export const newMemory = () => ({ finished: new Set<bigint>(), unreadable: new Set<bigint>() });

export async function roundCount(context: Pick<KeeperContext, 'publicClient' | 'sender' | 'cover'>) {
  return context.sender.read((at) =>
    context.publicClient.readContract({
      address: context.cover,
      abi: artifact('QuietCover').abi,
      functionName: 'roundCount',
      ...at,
    }),
  );
}

/**
 * Does what each round needs once. A round that fails is reported and left for the next time.
 * Rounds to be finished come last, so that waiting for their decryptions holds up no other round.
 * Returns how many actions were confirmed, and the rounds that failed.
 */
export async function keeperTick(context: KeeperContext, memory = newMemory()) {
  const { finished, unreadable } = memory;
  let done = 0;
  const failed: bigint[] = [];
  const report = (id: bigint, error: unknown) => {
    if (error instanceof SpendCapError) throw error;
    failed.push(id);
    context.log(`round ${String(id)}: ${describe(error)}`);
  };
  const count = await roundCount(context);
  const closing: bigint[] = [];
  for (let id = 0n; id < count; id++) {
    if (finished.has(id)) continue;
    try {
      const round = await readRound(context, id);
      if (round.phase === PHASE.cancelled || round.phase === PHASE.settled) finished.add(id);
      const now = await chainNow(context);
      // Settling needs no price, so none is read from expiry on.
      const price = round.phase === PHASE.active && now < round.expiry ? await readPrice(context, round) : [];
      if (price.length > 0) {
        const usable = readable(price, now);
        if (!usable && !unreadable.has(id)) {
          unreadable.add(id);
          context.log(`round ${String(id)}: price is stale or unreadable, so no readings are taken`);
        } else if (usable && unreadable.delete(id)) {
          context.log(`round ${String(id)}: price is usable again`);
        }
      }
      const action = nextAction(round, now, price, context);
      if (action === 'finish') closing.push(id);
      else if (action) {
        await performAction(context, id, action);
        done++;
      }
    } catch (error) {
      report(id, error);
    }
  }
  // Decrypted side by side, then sent one at a time, as they share one account.
  const calls = closing.map((id) => ({
    id,
    data: callFor(context, id, 'finish').then(
      (data) => ({ data }),
      (error: unknown) => ({ error }),
    ),
  }));
  for (const { id, data } of calls) {
    try {
      const answer = await data;
      if ('error' in answer) throw answer.error;
      await sendAction(context, id, 'finish', answer.data);
      done++;
    } catch (error) {
      report(id, error);
    }
  }
  return { done, failed };
}

const finishedKey = (cover: Address) => `finished rounds of ${cover}`;

/** The rounds an earlier run found cancelled or settled, which never change again. */
export function finishedRounds({ sender, cover }: Pick<KeeperContext, 'sender' | 'cover'>): Set<bigint> {
  return new Set((JSON.parse(sender.note(finishedKey(cover)) ?? '[]') as string[]).map(BigInt));
}

/**
 * For a scheduler: does everything that is due, including what each step makes due, such as
 * finishing after closing, and returns. Throws if anything could not be done.
 */
export async function keepOnce(context: KeeperContext): Promise<void> {
  let unresolved: unknown;
  await context.sender.recover().catch((error: unknown) => {
    unresolved = error;
    context.log(describe(error));
  });
  const memory = { ...newMemory(), finished: finishedRounds(context) };
  let failed: bigint[] = [];
  // A round goes through at most close, finish, a reading and settle without waiting.
  for (let pass = 0; pass < 4; pass++) {
    const tick = await keeperTick(context, memory);
    failed = tick.failed;
    if (tick.done === 0) break;
  }
  context.sender.note(finishedKey(context.cover), JSON.stringify([...memory.finished].map(String)));
  if (failed.length > 0) throw new Error(`could not serve round ${failed.map(String).join(', ')}: see above`);
  if (unresolved !== undefined) throw new Error('a transaction left by an earlier run is unresolved: see above');
}

/** Ticks until `stop` says so, waiting `pollSeconds` in between. Only the spending cap ends it. */
export async function runKeeper(
  context: KeeperContext,
  {
    pollSeconds,
    sleep,
    stop = () => false,
  }: { pollSeconds: number; sleep: (seconds: number) => Promise<void>; stop?: () => boolean },
): Promise<void> {
  const memory = newMemory();
  const report = (error: unknown) => {
    if (error instanceof SpendCapError) throw error;
    context.log(describe(error));
  };
  while (!stop()) {
    // What was left pending. One that cannot be resolved must not stop the other rounds.
    await context.sender.recover().catch(report);
    try {
      await keeperTick(context, memory);
    } catch (error) {
      report(error);
    }
    await sleep(pollSeconds);
  }
}

/** Cancels a round that has not finished closing 7 days after expiry, so everyone can take back. */
export async function cancelStuck(context: Omit<KeeperContext, 'zama'>, id: bigint) {
  const name = `cancelStuck round ${String(id)} of ${context.cover}`;
  const data = encodeFunctionData({ abi: artifact('QuietCover').abi, functionName: 'cancelStuck', args: [id] });
  return context.sender.send(name, context.account, { to: context.cover, data }, { repeat: true });
}

export const sleep = (seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

if (import.meta.main) {
  cli(async () => {
    const [command, id] = process.argv.slice(2);
    const path = deploymentPath();
    const context = liveContext(`${path}.keeper-journal.json`);
    const { quietCover } = requireDeployment(path);
    if (command === 'cancel-stuck') {
      if (!/^\d+$/.test(id)) throw new Error('usage: node scripts/keeper.ts cancel-stuck <round id>');
      await cancelStuck({ ...context, cover: quietCover }, BigInt(id));
    } else if (command === 'once') {
      await keepOnce({ ...context, cover: quietCover, zama: bscTestnetZama(context.publicClient) });
    } else if (command) {
      throw new Error(`unknown command ${command}`);
    } else {
      const zama = bscTestnetZama(context.publicClient);
      await runKeeper({ ...context, cover: quietCover, zama }, { pollSeconds: 10, sleep });
    }
  });
}
