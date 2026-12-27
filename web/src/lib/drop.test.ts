import { expect, test } from 'vitest';

import { DROP_SECONDS, dropOf, priceAt, REST_SECONDS, visitorRounds } from './drop';
import { nextStep } from './nextStep';
import { Phase, type Round } from './roundStatus';

const T = 100_000;

/** A visitor round read at `at`, whose demo price was last lowered until `droppedUntil`. */
function round(at: number, droppedUntil = 0, part: Partial<Round> = {}): Round {
  return {
    id: 4,
    readAt: at,
    coin: 'USDT',
    triggerPrice8: 97_000_000n,
    rateBps: 200,
    minAmount: 1n,
    maxAmount: 10n,
    maxParticipants: 12,
    cutoff: T - 1_000,
    expiry: T + 5_000,
    lowFor: 120,
    maxGap: 100,
    phase: Phase.Active,
    participants: 7,
    lowSince: 0,
    lastReading: 0,
    triggered: false,
    sources: [
      {
        address: '0x00000000000000000000000000000000000000f1',
        maxAge: 86_400,
        demo: true,
        price8: at < droppedUntil ? 90_000_000n : 100_000_000n,
        updatedAt: at,
        readAt: at,
        droppedUntil,
      },
    ],
    ...part,
  };
}
const until = T + DROP_SECONDS;

test('the price between two reads follows the feed’s own clock', () => {
  const [source] = round(T, until).sources;
  expect(priceAt(source!, until - 1)).toBe(90_000_000n);
  expect(priceAt(source!, until)).toBe(100_000_000n);
  expect(priceAt({ ...source!, droppedUntil: undefined, price8: 1n }, until)).toBe(1n);
});

test('a drop is offered only while cover runs, and only on the feed anyone can lower', () => {
  expect(dropOf(round(T), T)).toEqual({ state: 'ready' });
  for (const phase of [Phase.Joining, Phase.Closing, Phase.Triggered, Phase.Cancelled, Phase.Settled]) {
    expect(dropOf(round(T, 0, { phase }), T)).toBeNull();
  }
  const [feed] = round(T).sources;
  const other = { ...feed!, droppedUntil: undefined };
  // Chainlink, or the demo feed that only its owner sets.
  expect(dropOf(round(T, 0, { sources: [other] }), T)).toBeNull();
  // Another source would have to be low as well.
  expect(dropOf(round(T, 0, { sources: [feed!, other] }), T)).toBeNull();
  // A drop cannot open a payout that needs a lower price, or a longer time than it lasts.
  expect(dropOf(round(T, 0, { triggerPrice8: 89_000_000n }), T)).toBeNull();
  expect(dropOf(round(T, 0, { lowFor: 540 }), T)).toBeNull();
  expect(dropOf(round(T, 0, { lowFor: 539 }), T)).not.toBeNull();
});

test('a drop is not offered once the round would end before a payout', () => {
  // Three transactions of up to 30 seconds each, and the 120 seconds in between.
  const expiry = T + 210;
  expect(dropOf(round(T - 1, 0, { expiry }), T - 1)).toEqual({ state: 'ready' });
  expect(dropOf(round(T, 0, { expiry }), T)).toEqual({ state: 'late' });
  expect(dropOf(round(T, 0, { expiry }), expiry)).toBeNull();
});

test('during the rest after a drop, it says when the next one can start', () => {
  const nextAt = until + REST_SECONDS;
  expect(dropOf(round(T, until), until - 1)).toMatchObject({ state: 'low' });
  expect(dropOf(round(T, until), until)).toEqual({ state: 'rest', nextAt });
  expect(dropOf(round(T, until), nextAt - 1)).toEqual({ state: 'rest', nextAt });
  expect(dropOf(round(nextAt, until), nextAt)).toEqual({ state: 'ready' });
  // If the round is over before the next one can lead to a payout, waiting is no use.
  expect(dropOf(round(T, until, { expiry: nextAt + 211 }), until)).toEqual({ state: 'rest', nextAt });
  expect(dropOf(round(T, until, { expiry: nextAt + 210 }), until)).toEqual({ state: 'late' });
});

test('while the price is low, it says how much is proven and until when the next check counts', () => {
  expect(dropOf(round(T, until), T)).toEqual({
    state: 'low',
    until,
    proven: 0,
    checkAt: null,
    deadline: null,
    canFinish: true,
    nextAt: until + REST_SECONDS,
    again: true,
  });
  const running = { lowSince: T + 10, lastReading: T + 70 };
  expect(dropOf(round(T + 70, until, running), T + 100)).toMatchObject({
    proven: 60,
    checkAt: T + 120,
    deadline: T + 170,
  });
  expect(dropOf(round(T + 70, until, running), T + 170)).toMatchObject({ proven: 60, deadline: T + 170 });
  // The check that completes the time is due once that is surely over.
  const nearly = { lowSince: T, lastReading: T + 90 };
  expect(dropOf(round(T + 90, until, nearly), T + 100)).toMatchObject({ checkAt: T + 125 });
  // A check after that starts the timer again.
  expect(dropOf(round(T + 70, until, running), T + 171)).toMatchObject({ proven: 0, deadline: null });
});

test('a drop with too little time left says so', () => {
  // Without a timer: a check, the 120 seconds, and another check.
  expect(dropOf(round(T, until), until - 181)).toMatchObject({ canFinish: true });
  expect(dropOf(round(T, until), until - 180)).toMatchObject({ canFinish: false, again: true });
  // With one that is nearly done, a single check is enough.
  const running = { lowSince: until - 160, lastReading: until - 90 };
  expect(dropOf(round(until - 90, until, running), until - 31)).toMatchObject({ canFinish: true });
  expect(dropOf(round(until - 90, until, running), until - 30)).toMatchObject({ canFinish: false });
  // The end of the round counts like the end of the drop.
  const expiry = T + 300;
  expect(dropOf(round(T, until, { expiry }), T + 119)).toMatchObject({ canFinish: true, again: false });
  expect(dropOf(round(T, until, { expiry }), T + 120)).toMatchObject({ canFinish: false, again: false });
});

test('price checks are due by the price at that moment, not by the one last read', () => {
  // Read before the drop ended. The timer has nothing more to gain from a check right after it.
  const before = round(until - 5, until, { lowSince: until - 20, lastReading: until - 5 });
  expect(nextStep(before, until - 1)).toBeNull();
  expect(nextStep(before, until)).toBe('observe');
  // The last check waits until the chain has surely got there: the page's clock may be 5 seconds ahead.
  const last = round(T + 70, until, { lowSince: T, lastReading: T + 90, maxGap: 110 });
  expect(nextStep(last, T + 124)).toBeNull();
  expect(nextStep(last, T + 125)).toBe('observe');
  expect(nextStep({ ...last, readAt: T + 120 }, T + 120)).toBe('observe');
});

test('a lone visitor is sent to the filled round that closes soonest, and to one where cover runs', () => {
  const open = (id: number, part: Partial<Round> = {}) =>
    round(T, 0, { id, phase: Phase.Joining, participants: 6, cutoff: T + 1_000, expiry: T + 8_000, ...part });
  const pick = (...rounds: Round[]) => {
    const { join, watch } = visitorRounds(rounds, T);
    return [join?.id, watch?.id];
  };
  expect(pick()).toEqual([undefined, undefined]);
  expect(pick(open(1), open(2, { cutoff: T + 900 }), round(T))).toEqual([2, 4]);
  // Too few others, no place left, or too little time to get money and join.
  expect(pick(open(1, { participants: 5 }))).toEqual([undefined, undefined]);
  expect(pick(open(1, { participants: 12 }))).toEqual([undefined, undefined]);
  expect(pick(open(1, { cutoff: T + 299 }))).toEqual([undefined, undefined]);
  expect(pick(open(1, { cutoff: T + 300 }))).toEqual([1, undefined]);
  // Nothing to see where no payout can be reached any more, or on another source.
  expect(pick(round(T, 0, { expiry: T + 210 }))).toEqual([undefined, undefined]);
  const [feed] = round(T).sources;
  expect(pick(open(1, { sources: [{ ...feed!, droppedUntil: undefined }] }))).toEqual([undefined, undefined]);
});
