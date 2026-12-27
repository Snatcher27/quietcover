// The demo price that anyone can lower for a short time, and what that means for a round. The feed follows its
// own clock, so between two reads its price is known. `now` is always the chain's time.
import { CLOCK_ERROR, Phase, statusOf, TO_SEND, type PriceSource, type Round } from './roundStatus';

/** Constants of contracts/prices/PublicDemoFeed.sol. */
export const DROP_SECONDS = 600;
export const REST_SECONDS = 120;
export const DROPPED_PRICE = 90_000_000n;
export const NORMAL_PRICE = 100_000_000n;

export const priceAt = ({ price8, droppedUntil }: PriceSource, time: number): bigint | null =>
  droppedUntil === undefined ? price8 : time < droppedUntil ? DROPPED_PRICE : NORMAL_PRICE;

/** The feed of a round that anyone can lower, if no other source has a say in the payout. */
export function publicFeedOf({ sources }: Round) {
  const [feed, ...others] = sources;
  return feed?.droppedUntil !== undefined && others.length === 0 ? { droppedUntil: feed.droppedUntil } : null;
}

/** Whether one drop can open the payout of a round: two checks that are `lowFor` apart must fit into it. */
const canOpenPayout = (round: Round) =>
  publicFeedOf(round) !== null && DROPPED_PRICE <= round.triggerPrice8 && round.lowFor + 2 * TO_SEND < DROP_SECONDS;

export type Drop =
  /** It can be lowered now, with enough time left for a payout. */
  | { state: 'ready' }
  | {
      state: 'low';
      until: number;
      /** For how many seconds in a row the price checks have shown it low. */
      proven: number;
      /** When the next check is due, and until when it still counts. `null`: the timer is not running. */
      checkAt: number | null;
      deadline: number | null;
      /** Whether the timer could still start again after `deadline`, and run to its end in this drop. */
      canRestart: boolean;
      /** Whether this drop leaves enough time for a payout. */
      canFinish: boolean;
      /** When it can be lowered again, and whether that can still lead to a payout. */
      nextAt: number;
      again: boolean;
    }
  | { state: 'rest'; nextAt: number }
  /** The round ends before a new drop could lead to a payout. */
  | { state: 'late' };

/** What can be done about the demo price of a round, or `null` if a drop cannot open its payout at all. */
export function dropOf(round: Round, now: number): Drop | null {
  const { phase, readAt, expiry, lowFor, maxGap, lowSince, lastReading } = round;
  const feed = publicFeedOf(round);
  const time = Math.max(now, readAt);
  if (!feed || !canOpenPayout(round) || phase !== Phase.Active || time >= expiry) return null;

  const until = feed.droppedUntil;
  // The feed refuses a drop that comes a moment too early.
  const nextAt = until + REST_SECONDS + CLOCK_ERROR;
  /** Lowering the price, the first check and the last one each take a transaction. */
  const isInTime = (start: number) => start + lowFor + 3 * TO_SEND < expiry;
  if (time < until) {
    const end = Math.min(until, expiry);
    /** Starting the timer takes a transaction, and so does the check that completes it. */
    const canStart = (start: number) => start + lowFor + 2 * TO_SEND < end;
    const isRunning = lowSince !== 0 && time - lastReading <= maxGap;
    const full = lowSince + lowFor;
    // A check a moment too early would prove nothing, and cost a fee.
    const fullAt = readAt >= full ? readAt : full + CLOCK_ERROR;
    const stopsAt = lastReading + maxGap;
    // One more check first, if the timer would stop before the last: late enough to be the only one, if possible.
    const between = Math.max(
      lastReading + Math.floor(maxGap / 2),
      Math.min(fullAt + TO_SEND - maxGap, stopsAt - TO_SEND),
    );
    return {
      state: 'low',
      until,
      proven: isRunning ? lastReading - lowSince : 0,
      checkAt: !isRunning ? null : fullAt + TO_SEND <= stopsAt ? fullAt : Math.min(fullAt, between),
      deadline: isRunning ? Math.min(stopsAt, end) : null,
      canRestart: canStart(isRunning ? stopsAt : time),
      // A timer that runs is worth following to the last second.
      canFinish: isRunning ? Math.max(time, fullAt) < end : canStart(time),
      nextAt,
      again: isInTime(nextAt),
    };
  }
  if (time < nextAt && readAt < until + REST_SECONDS)
    return isInTime(nextAt) ? { state: 'rest', nextAt } : { state: 'late' };
  return isInTime(time) ? { state: 'ready' } : { state: 'late' };
}

/** The others a round needs before a lone visitor can count on it. Which sides they took, nobody can see. */
export const OTHERS = 6;
/** In seconds: getting test money and joining takes a few minutes. */
const TO_JOIN = 300;

/** Where someone who comes alone can see a whole round: one to join, and one whose payout can be opened now. */
export function visitorRounds(rounds: readonly Round[], now: number): { join?: Round; watch?: Round } {
  const joinable = rounds.filter(
    (round) =>
      canOpenPayout(round) &&
      statusOf(round, now).tone === 'open' &&
      round.participants >= OTHERS &&
      round.cutoff - now >= TO_JOIN,
  );
  const watchable = rounds.filter((round) => {
    const drop = dropOf(round, now);
    return drop?.state === 'ready' || (drop?.state === 'low' && drop.canFinish);
  });
  return {
    join: joinable.sort((a, b) => a.cutoff - b.cutoff)[0],
    watch: watchable.sort((a, b) => b.expiry - a.expiry)[0],
  };
}
