// Moves rounds forward: closes joining, finishes closing, reads the price and settles.
// Run: node scripts/keeper.ts            (keeps running)
//      node scripts/keeper.ts cancel-stuck <round id>
import { encodeFunctionData, type Address, type ContractFunctionArgs } from 'viem';

import { artifact, chainNow, cli, liveContext, sourceAbi, SpendCapError, type Context } from './chain.ts';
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
  lowSince: number;
  lastReading: number;
}

export interface SourcePrice {
  price8: bigint;
  updatedAt: number;
  maxAge: number;
}

/** As QuietCover: how far ahead of the block a price's time may be. */
const MAX_AHEAD = 60;

/**
 * What a round needs now, at chain time `now`, with `price` from each of its sources. Cancelling a
 * stuck round is never chosen here: it is a separate command.
 */
export function nextAction(round: RoundState, now: number, price: readonly SourcePrice[]): Action | null {
  switch (round.phase) {
    case PHASE.joining:
      return now >= round.cutoff ? 'close' : null;
    case PHASE.closing:
      return 'finish';
    case PHASE.triggered:
      return 'settle';
    case PHASE.active:
      return now >= round.expiry ? 'settle' : readingDue(round, now, price) ? 'observe' : null;
    default:
      return null;
  }
}

function readingDue(round: RoundState, now: number, price: readonly SourcePrice[]): boolean {
  const readable =
    price.length > 0 &&
    price.every(
      (p) => p.price8 > 0n && p.updatedAt > 0 && p.updatedAt <= now + MAX_AHEAD && now - p.updatedAt <= p.maxAge,
    );
  if (!readable) return false;
  if (round.lastReading === 0) return true;
  const low = price.every((p) => p.price8 <= round.triggerPrice8);
  // Start the timer, or clear it, as soon as the price crosses the trigger.
  if (low !== (round.lowSince !== 0)) return true;
  if (low && now >= round.lowSince + round.lowFor) return true;
  // Half the allowed gap leaves room for the transaction to be mined.
  return now - round.lastReading >= Math.floor(round.maxGap / 2);
}

export interface KeeperContext extends Context {
  cover: Address;
  zama: Zama;
}

export async function readRound(context: Pick<KeeperContext, 'publicClient' | 'cover'>, id: bigint) {
  const [terms, phase, participants, lowSince, lastReading, triggered] = await context.publicClient.readContract({
    address: context.cover,
    abi: artifact('QuietCover').abi,
    functionName: 'getRound',
    args: [id],
  });
  return { ...terms, phase, participants, lowSince, lastReading, triggered };
}

/** The price of each source. One that cannot be read counts as having none. */
export async function readPrice(
  { publicClient }: Pick<Context, 'publicClient'>,
  round: Awaited<ReturnType<typeof readRound>>,
): Promise<SourcePrice[]> {
  return Promise.all(
    round.sources.map(async (address, i) => {
      const [price8, updatedAt] = await publicClient.readContract({ address, abi: sourceAbi, functionName: 'read' });
      return { price8, updatedAt: Number(updatedAt), maxAge: round.maxAges[i] };
    }),
  );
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
      const handle = await context.publicClient.readContract({
        address: context.cover,
        abi,
        functionName: 'enoughHandle',
        args: [id],
      });
      const { cleartexts, proof } = await context.sender.timed(`decrypt yes/no of round ${String(id)}`, () =>
        context.zama.publicDecryptBool(handle),
      );
      const args: CoverCall = [id, cleartexts, proof];
      return encodeFunctionData({ abi, functionName: 'finishClosing', args });
    }
  }
}

/**
 * Sends one action. While it is unconfirmed, asking again waits for the same transaction and sends
 * nothing new.
 */
export async function performAction(context: KeeperContext, id: bigint, action: Action) {
  const name = `${action} round ${String(id)} of ${context.cover}`;
  const data = await callFor(context, id, action);
  return context.sender.send(name, context.account, { to: context.cover, data }, { repeat: true });
}

/** Does what each round needs once. A round that fails is reported and left for the next time. */
export async function keeperTick(context: KeeperContext, finished = new Set<bigint>()): Promise<void> {
  const count = await context.publicClient.readContract({
    address: context.cover,
    abi: artifact('QuietCover').abi,
    functionName: 'roundCount',
  });
  for (let id = 0n; id < count; id++) {
    if (finished.has(id)) continue;
    try {
      const round = await readRound(context, id);
      if (round.phase === PHASE.cancelled || round.phase === PHASE.settled) finished.add(id);
      const price = round.phase === PHASE.active ? await readPrice(context, round) : [];
      const action = nextAction(round, await chainNow(context), price);
      if (action) await performAction(context, id, action);
    } catch (error) {
      if (error instanceof SpendCapError) throw error;
      context.log(`round ${String(id)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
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
  const finished = new Set<bigint>();
  while (!stop()) {
    try {
      await context.sender.recover();
      await keeperTick(context, finished);
    } catch (error) {
      if (error instanceof SpendCapError) throw error;
      context.log(error instanceof Error ? error.message : String(error));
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
    } else if (command) {
      throw new Error(`unknown command ${command}`);
    } else {
      const zama = bscTestnetZama(context.publicClient);
      await runKeeper({ ...context, cover: quietCover, zama }, { pollSeconds: 10, sleep });
    }
  });
}
