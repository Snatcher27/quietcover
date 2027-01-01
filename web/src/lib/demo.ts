// The guided demo: which round a visitor is in, and the one thing to do next. All of it follows from the chain, so
// that it is right after a reload, and whoever took the last step. `now` is always the chain's time.
import { dropOf, isVisitorRound, readyAt, visitorRound } from './drop';
import type { Position } from './positions';
import { canCloseEarly, CLOCK_ERROR, isTooLate, joinPause, Phase, TO_SEND, type Round } from './roundStatus';
import type { AdvanceKind, Kind } from './transactions';
import type { WalletState } from './walletState';

/** The transactions of the demo, in order. A step's number is its place here. */
export const DEMO_KINDS = [
  'money',
  'operator',
  'join',
  'close',
  'start',
  'check',
  'payout',
  'collect',
] as const satisfies readonly Kind[];

/** The same by what each may cost at most: a check has the gas to settle, in case it is the one that opens the payout. */
export const DEMO_COSTS: readonly Kind[] = DEMO_KINDS.map((kind) => (kind === 'check' ? 'payout' : kind));

export type Wait =
  /** Until someone takes the places left, or joining ends. */
  | 'places'
  /** Until the next price check is worth sending. */
  | 'timer'
  /** Until the price can be lowered again. */
  | 'rest'
  /** Until cover ends, as no payout is possible any more. */
  | 'late';

export interface DemoStep {
  /** From 1 to 8. */
  number: number;
  /** Why there is nothing to press yet, and until when. */
  wait?: { why: Wait; until: number };
  /** By when the price check must arrive, and whether the timer could start again after that. */
  deadline?: { at: number; canRestart: boolean };
  /** How to call `advance`, for steps 5 to 7. */
  advance?: { kind: AdvanceKind; dropPrice: boolean };
}

/**
 * The next step of someone who has not joined. That there is a private balance says nothing about how much is in it, so
 * the test money is skipped only if there is `enough`.
 */
export const beforeJoining = ({ hasOperator }: Pick<WalletState, 'hasOperator'>, enough: boolean): DemoStep => ({
  number: !enough ? 1 : hasOperator ? 3 : 2,
});

/** The next step of someone who is in the round, up to collecting. */
export function afterJoining(round: Round, now: number): DemoStep {
  const { phase, readAt, cutoff, expiry, lowSince, lowFor } = round;
  switch (phase) {
    case Phase.Joining:
      return canCloseEarly(round) || readAt >= cutoff
        ? { number: 4 }
        : { number: 4, wait: { why: 'places', until: cutoff } };
    case Phase.Closing: {
      const kind = 'start';
      // It will be cancelled, whatever the price is.
      if (isTooLate(round)) return { number: 5, advance: { kind, dropPrice: false } };
      const next = lower({ ...round, phase: Phase.Active, lowSince: 0, lastReading: 0 }, now, kind);
      // Without time for a payout, cover starts all the same.
      return next.wait?.why === 'late' ? { number: 5, advance: { kind, dropPrice: false } } : next;
    }
    case Phase.Active: {
      if (readAt >= expiry) return { number: 7, advance: { kind: 'payout', dropPrice: false } };
      // Once the timer has run, anyone's checks in between can make this the one that opens the payout and settles.
      const kind = lowSince === 0 ? 'check' : 'payout';
      const drop = dropOf(round, now);
      if (drop?.state !== 'low' || drop.checkAt === null || drop.deadline === null || !drop.canFinish) {
        return lower(round, now, kind);
      }
      const { checkAt, deadline, canRestart } = drop;
      const isLast = checkAt >= lowSince + lowFor;
      // One in between that is mined a moment too early would need yet another after it.
      const from = isLast ? checkAt : Math.min(checkAt + CLOCK_ERROR, deadline - TO_SEND);
      return {
        number: isLast ? 7 : 6,
        ...(now < from && { wait: { why: 'timer', until: from } }),
        deadline: { at: deadline, canRestart },
        advance: { kind, dropPrice: false },
      };
    }
    case Phase.Triggered:
      return { number: 7, advance: { kind: 'payout', dropPrice: false } };
    case Phase.Cancelled:
    case Phase.Settled:
      return { number: 8 };
  }
}

/** Step 5: the price has to fall, and a first check has to show it. */
function lower(round: Round, now: number, kind: AdvanceKind): DemoStep {
  const drop = dropOf(round, now);
  const late: DemoStep = { number: 5, wait: { why: 'late', until: round.expiry } };
  switch (drop?.state) {
    case 'ready':
      return { number: 5, advance: { kind, dropPrice: true } };
    case 'low':
      if (drop.canFinish && drop.checkAt === null) return { number: 5, advance: { kind, dropPrice: true } };
      return drop.again ? { number: 5, wait: { why: 'rest', until: drop.nextAt } } : late;
    case 'rest':
      return { number: 5, wait: { why: 'rest', until: drop.nextAt } };
    default:
      return late;
  }
}

/** Whether checks have shown the price low before, but too far apart, so that the timer starts from zero. */
export const hasLapsed = ({ phase, lowSince, lastReading, maxGap }: Round, now: number) =>
  phase === Phase.Active && lowSince !== 0 && now - lastReading > maxGap;

/** The next step of a wallet in a round, if enough is known. The wallet may have been read before its positions were. */
export const stepFor = (
  { round, position }: Demo,
  wallet: Pick<WalletState, 'joined' | 'hasOperator'> | undefined,
  enough: boolean,
  now: number,
): DemoStep | undefined =>
  position || wallet?.joined ? afterJoining(round, now) : wallet && beforeJoining(wallet, enough);

/** What a wallet must be able to pay for at a step. Up to joining, the whole way: nobody should get stuck in the middle. */
export const costsFrom = ({ number, advance }: DemoStep): readonly Kind[] =>
  number <= 3 ? DEMO_COSTS.slice(number - 1) : [advance?.kind ?? DEMO_KINDS[number - 1] ?? 'check'];

/** The demo rounds that `positions` are in, newest first. */
const joinedDemos = (rounds: readonly Round[], positions: readonly Position[]) =>
  rounds
    .filter(isVisitorRound)
    .flatMap((round) => {
      const position = positions.find((one) => one.round === round.id);
      return position ? [{ round, position }] : [];
    })
    .sort((a, b) => b.round.id - a.round.id);

/** The round of a demo that was begun and not finished. */
export const unfinishedDemo = (rounds: readonly Round[], positions: readonly Position[]) =>
  joinedDemos(rounds, positions).find(({ position }) => !position.collected)?.round;

export interface Demo {
  round: Round;
  /** Unset until the visitor has joined it. */
  position?: Position;
}

/**
 * The round that the demo goes on with. `wanted` is the one in the page's address. `joining` is the one that a join of
 * this wallet is under way to: it stays, although that join may have taken its last place. `shown` is the one on offer so
 * far. It and `wanted` give way to another while their price is low, unless that is not `free`: a join may have been sent.
 */
export function pickDemo(
  rounds: readonly Round[],
  positions: readonly Position[],
  now: number,
  { wanted, joining, shown, free = true }: { wanted?: number; joining?: number; shown?: number; free?: boolean } = {},
): Demo | undefined {
  const joined = joinedDemos(rounds, positions);
  const named = (id: number | undefined) => rounds.find((round) => round.id === id);
  const pinned = named(joining);
  const open = visitorRound(rounds, now);
  /** A named round that still has its place, or the one that is ready sooner if nobody can join this one now. */
  const offer = (id: number | undefined) => {
    const round = named(id);
    if (!round || !open || !visitorRound([round], now)) return undefined;
    const isBetter = free && joinPause(round, now)?.reason === 'low' && readyAt(open, now) < readyAt(round, now);
    return { round: isBetter ? open : round };
  };
  return (
    joined.find(({ round }) => round.id === joining) ??
    (pinned && { round: pinned }) ??
    joined.find(({ round }) => round.id === wanted) ??
    offer(wanted) ??
    joined.find(({ position }) => !position.collected) ??
    // Someone who named a round wants a new one. Otherwise the last result is what they come back to.
    (wanted === undefined ? joined[0] : undefined) ??
    offer(shown) ??
    (open && { round: open }) ??
    joined[0]
  );
}
