// What a round's public data means at a given time, in words. `now` is always the chain's time. It
// runs on between reads, so it may only decide what time alone decides, such as that joining has
// ended. Whatever a transaction may have changed is judged at `readAt`, when the data was read.
import type { Address } from 'viem';

import { priceAt } from './feed';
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
  /** Nobody can join while a price is at or below this. */
  joinPrice8: bigint;
  rateBps: number;
  minAmount: bigint;
  maxAmount: bigint;
  maxParticipants: number;
  cutoff: number;
  expiry: number;
  lowFor: number;
  maxGap: number;
  /** Joining can be closed before the cutoff once every place is taken. */
  closeWhenFull: boolean;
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
  'Too little time is left for protection to run, so it will be cancelled and everyone gets back what they paid.';

const UNCONFIRMED = 'The result is being confirmed.';

/** Whether any price in the round is set by hand. */
export const isDemo = ({ sources }: Round) => sources.some(({ demo }) => demo);

const hasPlace = ({ participants, maxParticipants }: Round) => participants < maxParticipants;

/** Whether someone may join now or, if joining is only paused, soon. */
export const takesJoins = (round: Round, now: number) =>
  round.phase === Phase.Joining && now < round.cutoff && hasPlace(round);

/** Whether joining can be closed although its time is not over. */
export const canCloseEarly = (round: Round) => round.phase === Phase.Joining && round.closeWhenFull && !hasPlace(round);

export interface Pause {
  reason: 'low' | 'stale' | 'broken';
  source: PriceSource;
  price8: bigint | null;
  /** When a dropped demo price is surely back up. `null`: nobody can tell. */
  until: number | null;
}

/** Why the contract would refuse every join because of a price, or `null`. */
export function joinPause({ sources, joinPrice8 }: Round, now: number): Pause | null {
  for (const source of sources) {
    const { droppedUntil, readAt } = source;
    const health = sourceHealth(source);
    if (health !== 'fresh') return { reason: health, source, price8: null, until: null };
    // This page's clock may be a little ahead of the chain, which would refuse a join that comes too early.
    const isDropped = droppedUntil !== undefined && readAt < droppedUntil;
    const price8 = priceAt(source, isDropped ? now - CLOCK_ERROR : now);
    if (price8 !== null && price8 <= joinPrice8) {
      return { reason: 'low', source, price8, until: isDropped ? droppedUntil + CLOCK_ERROR : null };
    }
  }
  return null;
}

function pauseText({ reason, source, price8, until }: Pause, { coin, joinPrice8, cutoff }: Round, now: number) {
  const what = source.demo ? 'demo price' : `${coin} price`;
  if (reason === 'stale') {
    return `The ${what} is out of date, and nobody can join without a fresh one. It opens again once the source updates.`;
  }
  if (reason === 'broken') {
    return `The source gives no usable price right now, and nobody can join without one. It opens again once there is one.`;
  }
  const limit = `nobody can join at or below ${formatPrice(joinPrice8)}`;
  const price = formatPrice(price8 ?? 0n);
  if (until === null) {
    return `${source.demo ? 'The demo price' : coin} is at ${price}, and ${limit}. It opens again once the price is higher.`;
  }
  const back = until < cutoff ? `It opens again in ${timeLeft(until - now)}.` : 'Joining closes before that.';
  return `Someone dropped the demo price to ${price}, and ${limit}. ${back}`;
}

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
      if (canCloseEarly(round)) {
        return { tone: 'waiting', label: 'Full', detail: 'Every place is taken, so joining can be closed now.' };
      }
      if (!hasPlace(round)) return { tone: 'waiting', label: 'Full', detail: `Every place is taken. ${closes}` };
      const pause = joinPause(round, now);
      return pause
        ? { tone: 'waiting', label: 'Joining is paused', detail: pauseText(pause, round, now) }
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
        ? { tone: 'running', label: 'Protection is running', detail: `Protection ends in ${timeLeft(expiry - now)}.` }
        : {
            tone: 'waiting',
            label: 'Protection has ended',
            detail: readAt >= expiry ? 'There was no payout. Final amounts are being worked out.' : UNCONFIRMED,
          };
    case Phase.Triggered:
      return {
        tone: 'payout',
        label: 'Paying out',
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
export function currentStep(round: Round, now: number): Step | 'settling' {
  const { phase, cutoff, expiry } = round;
  switch (phase) {
    case Phase.Joining:
      return now < cutoff && !canCloseEarly(round) ? 'join' : 'check';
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
export function sourceHealth({
  price8,
  updatedAt,
  maxAge,
  readAt,
}: Pick<PriceSource, 'price8' | 'updatedAt' | 'maxAge' | 'readAt'>): 'fresh' | 'stale' | 'broken' {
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
  if (phase !== Phase.Active) return 'Not running. It can start once protection is running.';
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
