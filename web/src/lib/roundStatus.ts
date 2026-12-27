// What a round's public data means at a given time, in words. `now` is always the chain's time. It
// runs on between reads, so it may only decide what time alone decides, such as that joining has
// ended. Whatever a transaction may have changed is judged at `readAt`, when the data was read.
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
  readAt: number;
  /** Only for the demo feed that anyone can lower: until when its latest drop lasts or lasted. */
  droppedUntil?: number;
}

export interface Round {
  id: number;
  readAt: number;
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
export const MAX_AHEAD = 60;
/** In seconds: how long after someone presses the button their transaction may arrive. */
export const TO_SEND = 30;
/** How many seconds `now` may be ahead of the chain. */
export const CLOCK_ERROR = 5;

export interface Status {
  /** `open`: can be joined. `running`: cover is on. `waiting`: a step is due. */
  tone: 'open' | 'running' | 'waiting' | 'payout' | 'done';
  label: string;
  detail: string;
}

/** Whether `finishClosing` would by then cancel the round whatever the numbers are. */
export const isTooLate = ({ lowFor, expiry, readAt }: Round) => readAt + lowFor >= expiry;

const TOO_LATE =
  'Too little time is left for cover to run, so it will be cancelled and everyone gets back what they paid.';

const UNCONFIRMED = 'The result is being confirmed.';

/** Whether any price in the round is set by hand. */
export const isDemo = ({ sources }: Round) => sources.some(({ demo }) => demo);

export function statusOf(round: Round, now: number): Status {
  const { phase, cutoff, expiry, coin, triggerPrice8, readAt } = round;
  switch (phase) {
    case Phase.Joining: {
      if (now >= cutoff) {
        const next = isTooLate(round) ? TOO_LATE : 'Next, the contract checks that enough people joined.';
        const detail = readAt >= cutoff ? next : UNCONFIRMED;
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
        detail: isTooLate(round) ? TOO_LATE : 'Only a yes or no is made public, never the numbers.',
      };
    case Phase.Active:
      return now < expiry
        ? { tone: 'running', label: 'Cover is running', detail: `Cover ends in ${timeLeft(expiry - now)}.` }
        : {
            tone: 'waiting',
            label: 'Cover has ended',
            detail: readAt >= expiry ? 'There was no payout. Final amounts are being worked out.' : UNCONFIRMED,
          };
    case Phase.Triggered:
      return {
        tone: 'payout',
        label: 'Payout triggered',
        detail: `${isDemo(round) ? 'The demo price' : coin} stayed at or below ${formatPrice(triggerPrice8)} for long enough. Payouts are being worked out.`,
      };
    case Phase.Cancelled:
      return { tone: 'done', label: 'Cancelled', detail: 'If you joined, you can take back exactly what you paid.' };
    case Phase.Settled:
      return round.triggered
        ? { tone: 'payout', label: 'Finished with a payout', detail: 'If you joined, you can now collect.' }
        : { tone: 'done', label: 'Finished without a payout', detail: 'If you joined, you can now collect.' };
  }
}

export const statusText = (round: Round, now: number) => statusOf(round, now).label;

export type Step = 'join' | 'check' | 'cover' | 'collect';

/** `settling`: cover is over, and nobody can collect yet. */
export function currentStep({ phase, cutoff, expiry }: Round, now: number): Step | 'settling' {
  switch (phase) {
    case Phase.Joining:
      return now < cutoff ? 'join' : 'check';
    case Phase.Closing:
      return 'check';
    case Phase.Active:
      return now < expiry ? 'cover' : 'settling';
    case Phase.Triggered:
      return 'settling';
    case Phase.Cancelled:
    case Phase.Settled:
      return 'collect';
  }
}

/** `stale`: too old to count. `broken`: no usable price. Either one stops the round's price checks. */
export function sourceHealth({ price8, updatedAt, maxAge, readAt }: PriceSource): 'fresh' | 'stale' | 'broken' {
  if (!price8 || !updatedAt || updatedAt > readAt + MAX_AHEAD) return 'broken';
  return readAt - updatedAt > maxAge ? 'stale' : 'fresh';
}

/** Whether the low-price timer is running, going by the last price check on the chain. */
export function timerText(round: Round, now: number): string {
  const { phase, lowSince, lastReading, lowFor, maxGap, readAt } = round;
  if (phase === Phase.Triggered || round.triggered) {
    return `Finished. The ${isDemo(round) ? 'demo price' : 'price'} stayed low for ${formatDuration(lowFor)}.`;
  }
  if (phase === Phase.Cancelled || phase === Phase.Settled || now >= round.expiry) {
    return 'Not running. This round is over.';
  }
  if (phase !== Phase.Active) return 'Not running. It can start once cover is running.';
  if (lastReading === 0) return 'Not running. No price has been checked yet.';
  if (lowSince === 0) return `Not running. The last check was above ${formatPrice(round.triggerPrice8)}.`;
  if (readAt - lastReading > maxGap) {
    return 'Interrupted: checks came too far apart, so the next low one starts it again.';
  }
  if (lastReading === lowSince) {
    return `Running: it started at the last check, and needs ${formatDuration(lowFor)}.`;
  }
  const low = formatDuration(lastReading - lowSince);
  return `Running: low for ${low} of the ${formatDuration(lowFor)} needed, at the last check.`;
}
