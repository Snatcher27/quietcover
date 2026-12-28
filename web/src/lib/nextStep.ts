// The one thing that moves a round forward now, by the same rules as `nextAction` in the repository's
// scripts/keeper.ts, which does this by itself while it runs. Anyone may do it in its place.
import { dropOf } from './drop';
import { priceAt } from './feed';
import { canCloseEarly, CLOCK_ERROR, MAX_AHEAD, Phase, type PriceSource, type Round, TO_SEND } from './roundStatus';

export const PUBLIC_KINDS = ['close', 'finish', 'observe', 'settle', 'cancel'] as const;
export type PublicKind = (typeof PUBLIC_KINDS)[number];

/** As in the contract: how long after expiry a round that has not finished closing can be cancelled. */
const STUCK_AFTER = 7 * 86_400;

/**
 * `null` if nothing is due, or if the contract would refuse it. What must have come is judged at
 * `readAt`, when the chain had certainly got there. What must not be over is judged a little after `now`.
 */
export function nextStep(round: Round, now: number): PublicKind | null {
  const { phase, readAt, cutoff, expiry } = round;
  switch (phase) {
    case Phase.Joining:
      if (readAt < cutoff) return canCloseEarly(round) ? 'close' : null;
      return readAt >= expiry + STUCK_AFTER ? 'cancel' : 'close';
    case Phase.Closing:
      return readAt >= expiry + STUCK_AFTER ? 'cancel' : 'finish';
    case Phase.Triggered:
      return 'settle';
    case Phase.Active: {
      if (readAt >= expiry) return 'settle';
      // Where anyone can lower the price, a check is worth its fee only during a drop that can open the payout.
      const drop = dropOf(round, now);
      if (drop) return drop.state === 'low' && drop.canFinish && now >= (drop.checkAt ?? 0) ? 'observe' : null;
      const time = Math.max(now, readAt);
      return time + TO_SEND < expiry && isReadingDue(round, time) ? 'observe' : null;
    }
    default:
      return null;
  }
}

type Progress = Pick<Round, 'phase' | 'triggered' | 'lastReading'>;

/**
 * Whether the chain shows that a transaction has done `step`. That a step is not due any more does not
 * prove it: the price may have changed or gone out of date, or cover may have ended. `before` is the round
 * as it was when the step was still due.
 */
export function isDone(step: PublicKind, { phase, triggered, lastReading }: Progress, before?: Progress): boolean {
  switch (step) {
    case 'close':
      return phase !== Phase.Joining;
    case 'finish':
      return phase !== Phase.Closing;
    case 'cancel':
      return phase !== Phase.Joining && phase !== Phase.Closing;
    case 'settle':
      return phase === Phase.Settled;
    case 'observe':
      return triggered || (before !== undefined && lastReading > before.lastReading);
  }
}

const isUsable = ({ price8, updatedAt, maxAge, readAt }: PriceSource, time: number) =>
  !!price8 && !!updatedAt && updatedAt <= readAt + MAX_AHEAD && time + TO_SEND - updatedAt <= maxAge;

function isReadingDue({ readAt, sources, lastReading, lowSince, lowFor, maxGap, triggerPrice8 }: Round, time: number) {
  if (sources.length === 0 || !sources.every((source) => isUsable(source, time))) return false;
  if (lastReading === 0) return true;
  const low = sources.every((source) => {
    const price8 = priceAt(source, time);
    return price8 !== null && price8 <= triggerPrice8;
  });
  // The timer should start, or be cleared, as soon as the price crosses the trigger.
  if (low !== (lowSince !== 0)) return true;
  // A check a moment too early would prove nothing, and cost a fee.
  if (low && Math.max(readAt, time - CLOCK_ERROR) >= lowSince + lowFor) return true;
  return time - lastReading >= Math.floor(maxGap / 2);
}
