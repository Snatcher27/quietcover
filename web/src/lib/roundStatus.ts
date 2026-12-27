// What a round's public data means at a given time, in words. `now` is always the chain's time.
import type { Address } from 'viem';

import { formatDuration, formatPrice, timeLeft } from './format';

/** The contract's phases, by number. */
export const Phase = { Joining: 0, Closing: 1, Active: 2, Triggered: 3, Cancelled: 4, Settled: 5 } as const;
export type Phase = (typeof Phase)[keyof typeof Phase];

export interface PriceSource {
  address: Address;
  /** The oldest its price may be, in seconds. */
  maxAge: number;
  /** Set by hand for demonstrations. `null` if the source did not answer. */
  demo: boolean | null;
  price8: bigint | null;
  updatedAt: number | null;
}

export interface Round {
  id: number;
  coin: string;
  triggerPrice8: bigint;
  rateBps: number;
  minAmount: bigint;
  maxAmount: bigint;
  maxParticipants: number;
  cutoff: number;
  expiry: number;
  lowFor: number;
  maxGap: number;
  phase: Phase;
  participants: number;
  lowSince: number;
  lastReading: number;
  triggered: boolean;
  sources: PriceSource[];
}

/** The contract needs this many paid buyers, and as many paid investors. */
export const MIN_PER_SIDE = 3;
/** How far ahead of the chain a price's time may be. */
const MAX_AHEAD = 60;

export interface Status {
  /** `open`: can be joined. `running`: cover is on. `waiting`: a step is due. */
  tone: 'open' | 'running' | 'waiting' | 'payout' | 'done';
  label: string;
  detail: string;
}

/** Whether `finishClosing` would now cancel the round whatever the numbers are. */
export const isTooLate = ({ lowFor, expiry }: Round, now: number) => now + lowFor >= expiry;

const TOO_LATE =
  'Too little time is left for cover to run, so it will be cancelled and everyone gets back what they paid.';

export function statusOf(round: Round, now: number): Status {
  const { phase, cutoff, expiry, coin, triggerPrice8 } = round;
  switch (phase) {
    case Phase.Joining: {
      if (now >= cutoff) {
        const detail = isTooLate(round, now) ? TOO_LATE : 'Next, the contract checks that enough people joined.';
        return { tone: 'waiting', label: 'Joining has ended', detail };
      }
      const closes = `Joining closes in ${timeLeft(cutoff - now)}.`;
      return round.participants >= round.maxParticipants
        ? { tone: 'waiting', label: 'Full', detail: `Every place is taken. ${closes}` }
        : { tone: 'open', label: 'Open to join', detail: closes };
    }
    case Phase.Closing:
      return {
        tone: 'waiting',
        label: 'Checking enough people joined',
        detail: isTooLate(round, now) ? TOO_LATE : 'Only a yes or no is made public, never the numbers.',
      };
    case Phase.Active:
      return now < expiry
        ? { tone: 'running', label: 'Cover is running', detail: `Cover ends in ${timeLeft(expiry - now)}.` }
        : {
            tone: 'waiting',
            label: 'Cover has ended',
            detail: 'There was no payout. Final amounts are being worked out.',
          };
    case Phase.Triggered:
      return {
        tone: 'payout',
        label: 'Payout triggered',
        detail: `${coin} stayed at or below ${formatPrice(triggerPrice8)} for long enough. Payouts are being worked out.`,
      };
    case Phase.Cancelled:
      return { tone: 'done', label: 'Cancelled', detail: 'Everyone who joined can take back exactly what they paid.' };
    case Phase.Settled:
      return round.triggered
        ? { tone: 'payout', label: 'Finished with a payout', detail: 'Everyone who joined can now collect.' }
        : { tone: 'done', label: 'Finished without a payout', detail: 'Everyone who joined can now collect.' };
  }
}

export const statusText = (round: Round, now: number) => statusOf(round, now).label;

export type Step = 'join' | 'cover' | 'collect';

export function currentStep({ phase, cutoff }: Round, now: number): Step {
  if (phase === Phase.Cancelled || phase === Phase.Settled) return 'collect';
  return phase === Phase.Joining && now < cutoff ? 'join' : 'cover';
}

/** `stale`: too old to count. `broken`: no usable price. Either one stops the round's price checks. */
export function sourceHealth({ price8, updatedAt, maxAge }: PriceSource, now: number): 'fresh' | 'stale' | 'broken' {
  if (!price8 || !updatedAt || updatedAt > now + MAX_AHEAD) return 'broken';
  return now - updatedAt > maxAge ? 'stale' : 'fresh';
}

/** Whether the low-price timer is running, going by the last price check on the chain. */
export function timerText(round: Round, now: number): string {
  const { phase, lowSince, lastReading, lowFor, maxGap } = round;
  if (phase === Phase.Triggered || round.triggered) {
    return `Finished. The price stayed low for ${formatDuration(lowFor)}.`;
  }
  if (phase === Phase.Cancelled || phase === Phase.Settled || now >= round.expiry) {
    return 'Not running. This round is over.';
  }
  if (phase !== Phase.Active) return 'Not running. It can start once cover is running.';
  if (lastReading === 0) return 'Not running. No price has been checked yet.';
  if (lowSince === 0) return `Not running. The last check was above ${formatPrice(round.triggerPrice8)}.`;
  if (now - lastReading > maxGap) {
    return 'Interrupted: checks came too far apart, so the next low one starts it again.';
  }
  const low = Math.min(now - lowSince, lowFor);
  return `Running: low for ${formatDuration(low)} of the ${formatDuration(lowFor)} needed.`;
}

/** Whether any price in the round is set by hand. */
export const isDemo = ({ sources }: Round) => sources.some(({ demo }) => demo);
