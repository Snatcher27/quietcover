// What the demo price that anyone can lower means for a round. `now` is always the chain's time.
import { DROP_SECONDS, DROPPED_PRICE, REST_SECONDS } from './feed';
import type { Kind } from './transactions';
import { CLOCK_ERROR, isDemo, joinPause, Phase, takesJoins, TO_SEND, type Round } from './roundStatus';

/** The feed of a round that anyone can lower, if no other source has a say in the payout. */
export function publicFeedOf({ sources }: Round) {
  const [feed, ...others] = sources;
  return feed?.droppedUntil !== undefined && others.length === 0 ? { droppedUntil: feed.droppedUntil } : null;
}

/** Whether one drop can open the payout of a round: two checks that are `lowFor` apart must fit into it. */
const canOpenPayout = (round: Round) =>
  publicFeedOf(round) !== null && DROPPED_PRICE <= round.triggerPrice8 && round.lowFor + 2 * TO_SEND < DROP_SECONDS;

/** The fewest price checks that can show the price low for long enough. */
export const checksFor = ({ lowFor, maxGap }: Round) => 1 + Math.ceil(lowFor / maxGap);

/** Every transaction of one person who takes a round from its last place to collecting a payout. */
export const wholeWay = (round: Round) =>
  [
    ...(['mint', 'approve', 'wrap', 'operator', 'join', 'close', 'finish', 'drop'] as const),
    ...Array<'observe'>(checksFor(round)).fill('observe'),
    ...(['settle', 'collect'] as const),
  ] satisfies Kind[];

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
/** In seconds: connecting, getting test money and joining take a while for someone new. */
const TO_JOIN = 1_800;

/** Whether one person can take a round from its last place to a payout, without waiting for its cutoff. */
export const isVisitorRound = (round: Round) =>
  canOpenPayout(round) && round.closeWhenFull && round.maxParticipants > OTHERS;

/** Joining may be paused in it: it goes on by itself, and getting ready takes a few minutes anyway. */
const hasTimeToJoin = (round: Round, now: number) => takesJoins(round, now) && round.cutoff - now >= TO_JOIN;

/** From when someone could join a round and lower its price at once: 0 for now. Until then both take a wait. */
export function readyAt(round: Round, now: number): number {
  const pause = joinPause(round, now);
  if (pause?.until === null) return Infinity;
  const at = (publicFeedOf(round)?.droppedUntil ?? 0) + REST_SECONDS + CLOCK_ERROR;
  return at <= now ? 0 : at;
}

/**
 * The round where someone who comes alone can see everything: it has one place left. The one with the shortest wait for
 * its price, and of several, the one that closes the soonest.
 */
export const visitorRound = (rounds: readonly Round[], now: number): Round | undefined =>
  rounds
    .filter(
      (round) => isVisitorRound(round) && hasTimeToJoin(round, now) && round.participants === round.maxParticipants - 1,
    )
    .map((round) => ({ round, at: readyAt(round, now) }))
    .sort((a, b) => (a.at === b.at ? a.round.cutoff - b.round.cutoff : a.at - b.at))[0]?.round;

/** Another round like `gone` that still takes joins, for someone who can no longer join that one. */
export function otherRound(rounds: readonly Round[], gone: Round, now: number): Round | undefined {
  const others = rounds.filter(({ id }) => id !== gone.id);
  if (isVisitorRound(gone)) return visitorRound(others, now);
  return others
    .filter((round) => !isVisitorRound(round) && isDemo(round) === isDemo(gone) && hasTimeToJoin(round, now))
    .sort((a, b) => b.cutoff - a.cutoff)[0];
}
