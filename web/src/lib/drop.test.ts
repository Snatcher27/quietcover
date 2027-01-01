import { expect, test } from 'vitest';

import { dropOf, otherRound, visitorRound } from './drop';
import { DROP_SECONDS, priceAt, REST_SECONDS } from './feed';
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
    joinPrice8: 99_000_000n,
    rateBps: 200,
    minAmount: 1n,
    maxAmount: 10n,
    maxParticipants: 12,
    cutoff: T - 1_000,
    expiry: T + 5_000,
    lowFor: 120,
    maxGap: 100,
    closeWhenFull: true,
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
  // The page's clock may be 5 seconds ahead of the chain, which would refuse a drop that comes too early.
  const nextAt = until + REST_SECONDS + 5;
  expect(dropOf(round(T, until), until - 1)).toMatchObject({ state: 'low' });
  expect(dropOf(round(T, until), until)).toEqual({ state: 'rest', nextAt });
  expect(dropOf(round(T, until), nextAt - 1)).toEqual({ state: 'rest', nextAt });
  expect(dropOf(round(T, until), nextAt)).toEqual({ state: 'ready' });
  expect(dropOf(round(nextAt - 5, until), nextAt - 5)).toEqual({ state: 'ready' });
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
    canRestart: true,
    canFinish: true,
    nextAt: until + REST_SECONDS + 5,
    again: true,
  });
  const running = { lowSince: T + 10, lastReading: T + 70 };
  expect(dropOf(round(T + 70, until, running), T + 100)).toMatchObject({
    proven: 60,
    checkAt: T + 135,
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
  // The end of the round counts like the end of the drop.
  const expiry = T + 300;
  expect(dropOf(round(T, until, { expiry }), T + 119)).toMatchObject({ canFinish: true, again: false });
  expect(dropOf(round(T, until, { expiry }), T + 120)).toMatchObject({ canFinish: false, again: false });
});

test('someone who presses when told to needs only the fewest checks', () => {
  const checkAt = (lowSince: number, lastReading: number, part: Partial<Round> = {}) => {
    const drop = dropOf(round(lastReading, until, { lowSince, lastReading, ...part }), lastReading);
    return drop?.state === 'low' ? drop.checkAt : undefined;
  };
  // The second check comes just late enough for the third to complete the 120 seconds, with 30 seconds to send it.
  expect(checkAt(T, T)).toBe(T + 55);
  expect(checkAt(T, T + 55)).toBe(T + 125);
  // One mined a second too early still needs another in between.
  expect(checkAt(T, T + 54)).toBe(T + 104);
  // If a single check can complete it, none is needed in between.
  expect(checkAt(T, T, { lowFor: 65 })).toBe(T + 70);
  // Never so late that the timer might stop: 30 seconds are left to send it.
  expect(checkAt(T, T, { lowFor: 500 })).toBe(T + 70);
});

test('the check that opens the payout is offered for as long as the price is low', () => {
  const at = (time: number, lowSince: number, lastReading: number, part: Partial<Round> = {}) => {
    const one = round(lastReading, until, { lowSince, lastReading, ...part });
    return { drop: dropOf(one, time), step: nextStep(one, time) };
  };
  const canFinish = { state: 'low', canFinish: true };
  // First check 178 seconds before the end, another 78 seconds later.
  const [first, second] = [until - 178, until - 100];
  expect(at(until - 54, first, second)).toMatchObject({ drop: canFinish, step: null });
  for (const time of [until - 53, until - 30, until - 1]) {
    expect(at(time, first, second)).toMatchObject({ drop: { ...canFinish, deadline: until }, step: 'observe' });
  }
  expect(at(until, first, second)).toMatchObject({ drop: { state: 'rest' }, step: null });

  // First check 153 seconds before the end, another 75 seconds later.
  const [third, fourth] = [until - 153, until - 78];
  for (const time of [until - 31, until - 30, until - 29]) {
    expect(at(time, third, fourth)).toMatchObject({ drop: canFinish, step: null });
  }
  for (const time of [until - 28, until - 1]) {
    expect(at(time, third, fourth)).toMatchObject({ drop: canFinish, step: 'observe' });
  }
  // The same up to the end of the round.
  const expiry = until - 100;
  const near = [expiry - 140, expiry - 60, { expiry }] as const;
  expect(at(expiry - 1, ...near)).toMatchObject({ drop: { ...canFinish, deadline: expiry }, step: 'observe' });
  // A timer that cannot be complete before the price is back.
  expect(at(until - 60, until - 126, until - 80)).toMatchObject({ drop: canFinish });
  expect(at(until - 60, until - 125, until - 80)).toMatchObject({ drop: { canFinish: false }, step: null });
});

test('a missed deadline is said to restart the timer only if the drop then has time for a new one', () => {
  const running = (lastReading: number, part: Partial<Round> = {}) =>
    dropOf(round(lastReading, until, { lowSince: lastReading, lastReading, ...part }), lastReading);
  // The 100 seconds to the deadline, then a check, the 120 seconds, and another check.
  expect(running(until - 281)).toMatchObject({ canRestart: true });
  expect(running(until - 280)).toMatchObject({ canRestart: false });
  expect(running(T, { expiry: T + 281 })).toMatchObject({ canRestart: true });
  expect(running(T, { expiry: T + 280 })).toMatchObject({ canRestart: false });
});

test('price checks are due by the price at that moment, not by the one last read', () => {
  // At the normal price, a check would prove nothing.
  const before = round(until - 5, until, { lowSince: until - 130, lastReading: until - 60 });
  expect(nextStep(before, until - 1)).toBe('observe');
  expect(nextStep(before, until)).toBeNull();
  // The last check waits until the chain has surely got there: the page's clock may be 5 seconds ahead.
  const last = round(T + 70, until, { lowSince: T, lastReading: T + 90, maxGap: 110 });
  expect(nextStep(last, T + 124)).toBeNull();
  expect(nextStep(last, T + 125)).toBe('observe');
  expect(nextStep({ ...last, readAt: T + 120 }, T + 120)).toBe('observe');
});

/** A visitor round that is open, with one place left. */
const open = (id: number, part: Partial<Round> = {}) =>
  round(T, 0, {
    id,
    phase: Phase.Joining,
    participants: 6,
    maxParticipants: 7,
    cutoff: T + 10_000,
    expiry: T + 80_000,
    ...part,
  });

test('a lone visitor is sent to a round with one place left that closes soonest', () => {
  const pick = (...rounds: Round[]) => visitorRound(rounds, T)?.id;
  const none = undefined;
  expect(pick()).toBe(none);
  expect(pick(open(1), open(2, { cutoff: T + 9_000 }), round(T))).toBe(2);
  // Not the last place, too few others, no place left, or too little time to get money and join.
  expect(pick(open(1, { maxParticipants: 8 }))).toBe(none);
  expect(pick(open(1, { participants: 5, maxParticipants: 6 }))).toBe(none);
  expect(pick(open(1, { participants: 7 }))).toBe(none);
  expect(pick(open(1, { cutoff: T + 1_799 }))).toBe(none);
  expect(pick(open(1, { cutoff: T + 1_800 }))).toBe(1);
  // It would have to wait for the cutoff.
  expect(pick(open(1, { closeWhenFull: false }))).toBe(none);
  // Lowering the demo price could not open its payout.
  expect(pick(open(1, { triggerPrice8: 89_000_000n }))).toBe(none);
  expect(pick(open(1, { lowFor: 540 }))).toBe(none);
  // Nothing to see where no payout can be reached any more, or on another source.
  expect(pick(round(T, 0, { expiry: T + 210 }))).toBe(none);
  const [feed] = round(T).sources;
  expect(pick(open(1, { sources: [{ ...feed!, droppedUntil: undefined }] }))).toBe(none);
});

test('during a drop the round for a lone visitor is still named, as joining goes on after it', () => {
  const [feed] = round(T, until).sources;
  expect(visitorRound([open(1, { sources: [feed!] })], T)?.id).toBe(1);
});

test('a lone visitor is sent to a round whose price is up, then to the one with the shortest wait', () => {
  const on = (id: number, droppedUntil: number, part: Partial<Round> = {}) =>
    open(id, { sources: [...round(T, droppedUntil).sources], ...part });
  const pick = (...rounds: Round[]) => visitorRound(rounds, T)?.id;
  const soon = { cutoff: T + 9_000 };
  expect(pick(on(1, until, soon), on(2, 0))).toBe(2);
  // It can be joined, but not be lowered again yet.
  expect(pick(on(1, T - 10, soon), on(2, 0))).toBe(2);
  expect(pick(on(1, until, soon), on(2, T - 10))).toBe(2);
  expect(pick(on(1, until, soon), on(2, until - 60))).toBe(2);
  // Long enough ago to make no difference.
  expect(pick(on(1, T - REST_SECONDS - 5, soon), on(2, 0))).toBe(1);
  const [feed] = round(T).sources;
  const unread = on(1, 0, { ...soon, sources: [{ ...feed!, price8: null }] });
  expect(pick(unread, on(2, until))).toBe(2);
  expect(pick(unread)).toBe(1);
});

test('someone whose round is gone is led to another of the same kind', () => {
  const full = open(1, { participants: 7 });
  const [feed] = round(T).sources;
  const real = { ...feed!, demo: false, droppedUntil: undefined };
  const chainlink = open(7, { closeWhenFull: false, maxParticipants: 20, sources: [real] });
  expect(otherRound([full, open(2), open(3, { cutoff: T + 9_000 }), chainlink], full, T)?.id).toBe(3);
  expect(otherRound([full, chainlink], full, T)?.id).toBeUndefined();
  // From any other round, to one like it that takes joins.
  const gone = open(6, { ...chainlink, id: 6, participants: 20 });
  expect(otherRound([gone, open(2), chainlink], gone, T)?.id).toBe(7);
  expect(otherRound([gone], gone, T)).toBeUndefined();
});
