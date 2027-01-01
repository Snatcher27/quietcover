import { expect, test } from 'vitest';

import { afterJoining, beforeJoining, DEMO_KINDS, hasLapsed, pickDemo, unfinishedDemo } from './demo';
import { DROP_SECONDS, REST_SECONDS } from './feed';
import type { Position } from './positions';
import { Phase, type Round } from './roundStatus';

const T = 100_000;
const until = T + DROP_SECONDS;
const TERMS = [
  { lowFor: 120, maxGap: 100 },
  { lowFor: 90, maxGap: 89 },
];

/** A full demo round read at `readAt`, whose price was last lowered until `droppedUntil`. */
const round = (part: Partial<Round> = {}, droppedUntil = 0): Round => ({
  id: 4,
  readAt: T,
  coin: 'USDT',
  triggerPrice8: 97_000_000n,
  joinPrice8: 99_000_000n,
  rateBps: 200,
  minAmount: 1n,
  maxAmount: 10n,
  maxParticipants: 7,
  cutoff: T + 50_000,
  expiry: T + 80_000,
  lowFor: 90,
  maxGap: 89,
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
      price8: 100_000_000n,
      updatedAt: T,
      readAt: T,
      droppedUntil,
    },
  ],
  ...part,
});

test('before joining, a step that is done already is skipped', () => {
  for (const hasOperator of [false, true]) expect(beforeJoining({ hasOperator }, false).number).toBe(1);
  expect(beforeJoining({ hasOperator: false }, true).number).toBe(2);
  expect(beforeJoining({ hasOperator: true }, true).number).toBe(3);
  expect(DEMO_KINDS).toHaveLength(8);
});

test('each phase of a round has its step', () => {
  expect(afterJoining(round({ phase: Phase.Joining }), T)).toEqual({ number: 4 });
  expect(afterJoining(round({ phase: Phase.Joining, participants: 6 }), T)).toEqual({
    number: 4,
    wait: { why: 'places', until: T + 50_000 },
  });
  expect(afterJoining(round({ phase: Phase.Closing }), T)).toEqual({
    number: 5,
    advance: { kind: 'start', dropPrice: true },
  });
  expect(afterJoining(round(), T)).toEqual({ number: 5, advance: { kind: 'check', dropPrice: true } });
  expect(afterJoining(round({ phase: Phase.Triggered }), T)).toMatchObject({ number: 7, advance: { kind: 'payout' } });
  expect(afterJoining(round({ expiry: T }), T)).toMatchObject({ number: 7, advance: { kind: 'payout' } });
  for (const phase of [Phase.Settled, Phase.Cancelled])
    expect(afterJoining(round({ phase }), T)).toEqual({ number: 8 });
});

for (const terms of TERMS) {
  test(`with ${String(terms.lowFor)} s low, three checks sent when offered are enough`, () => {
    const first = T + 5;
    const second = afterJoining(round({ ...terms, readAt: first, lowSince: first, lastReading: first }, until), first);
    expect(second).toMatchObject({ number: 6, wait: { why: 'timer' }, deadline: { at: first + terms.maxGap } });
    // There is half a minute to press and confirm.
    expect(second.deadline!.at - second.wait!.until).toBeGreaterThanOrEqual(30);
    for (const lastReading of [second.wait!.until, first + terms.maxGap]) {
      const read = round({ ...terms, readAt: lastReading, lowSince: first, lastReading }, until);
      const third = afterJoining(read, lastReading);
      const from = third.wait?.until ?? lastReading;
      expect(third.number).toBe(7);
      expect(from).toBeGreaterThanOrEqual(first + terms.lowFor);
      expect(third.deadline!.at - from).toBeGreaterThanOrEqual(25);
      expect(afterJoining(read, from)).toMatchObject({ number: 7, advance: { kind: 'payout', dropPrice: false } });
      expect(afterJoining(read, from).wait).toBeUndefined();
    }
  });
}

test('a check after which others could open the payout has the gas to settle', () => {
  const kindAt = (now: number) =>
    afterJoining(round({ lowFor: 120, maxGap: 100, lowSince: T, lastReading: T }, until), now).advance?.kind;
  for (const now of [T, T + 59, T + 99, T + 200]) expect(kindAt(now)).toBe('payout');
  // Only the first one is sure to start the timer, and no more.
  expect(afterJoining(round({}, until), T).advance?.kind).toBe('check');
});

test('checks that came too far apart lead back to a first one', () => {
  const late = round({ lowSince: T, lastReading: T }, until);
  expect(afterJoining(late, T + 89).number).toBe(6);
  expect(afterJoining(late, T + 90)).toEqual({ number: 5, advance: { kind: 'payout', dropPrice: true } });
  expect([hasLapsed(late, T + 89), hasLapsed(late, T + 90)]).toEqual([false, true]);
  expect(hasLapsed(round(), T + 90)).toBe(false);
});

test('a drop that is over, or ends too soon for the timer, is waited out', () => {
  const nextAt = until + REST_SECONDS + 5;
  const rest = { number: 5, wait: { why: 'rest', until: nextAt } };
  for (const phase of [Phase.Active, Phase.Closing]) {
    expect(afterJoining(round({ phase }, until), until - 140)).toEqual(rest);
    expect(afterJoining(round({ phase }, until), until + 10)).toEqual(rest);
    expect(afterJoining(round({ phase }, until), until - 200).wait).toBeUndefined();
    expect(afterJoining(round({ phase }, until), nextAt).wait).toBeUndefined();
  }
});

test('without time for a payout, cover still starts, and then its end is waited for', () => {
  const expiry = T + 150;
  expect(afterJoining(round({ phase: Phase.Closing, expiry }), T)).toEqual({
    number: 5,
    advance: { kind: 'start', dropPrice: false },
  });
  expect(afterJoining(round({ expiry }), T)).toEqual({ number: 5, wait: { why: 'late', until: expiry } });
});

const position = (id: number, collected = false): Position => ({
  round: id,
  who: '0x00000000000000000000000000000000000000a1',
  paid: '0x01',
  cover: '0x02',
  deposit: '0x03',
  filled: null,
  payout: null,
  collected,
});
const open = (id: number, part: Partial<Round> = {}) => round({ id, phase: Phase.Joining, participants: 6, ...part });

test('the demo goes on with the round that was begun, then with the last result, then with an open one', () => {
  const rounds = [open(1), round({ id: 2 }), round({ id: 3, phase: Phase.Settled }), open(4, { cutoff: T + 60_000 })];
  const pick = (positions: Position[], more = {}) => pickDemo(rounds, positions, T, more)?.round.id;
  expect(pick([])).toBe(1);
  expect(pick([position(2), position(3, true)])).toBe(2);
  expect(pick([position(3, true)])).toBe(3);
  // Doing it again names the round.
  expect(pick([position(3, true)], { wanted: 4 })).toBe(4);
  expect(pick([position(3, true)], { wanted: 3 })).toBe(3);
  // One that is full by now gives way to the next.
  expect(pick([position(3, true)], { wanted: 2 })).toBe(1);
  // Our own join has filled round 2, and the position is not read yet.
  expect(pick([], { joining: 2 })).toBe(2);
  expect(pickDemo([round({ id: 2 })], [], T)).toBeUndefined();
  expect(unfinishedDemo(rounds, [position(2), position(3, true)])?.id).toBe(2);
  expect(unfinishedDemo(rounds, [position(3, true)])).toBeUndefined();
});

const OTHER = '0x00000000000000000000000000000000000000f2';
/** An open round, on a demo price of its own if `address` says so, that was last lowered until `droppedUntil`. */
const offered = (id: number, droppedUntil = 0, part: Partial<Round> = {}): Round => {
  const made = round({ id, phase: Phase.Joining, participants: 6, ...part }, droppedUntil);
  return { ...made, sources: made.sources.map((source) => ({ ...source, address: id % 2 ? OTHER : source.address })) };
};

test('a round on offer stays until nobody can join it, and gives way only to one that is ready sooner', () => {
  const pick = (rounds: Round[], more = {}) => pickDemo(rounds, [], T, more)?.round.id;
  const late = { cutoff: T + 60_000 };
  // Another one is chosen first, but this one is being shown.
  expect(pick([offered(1), offered(2, 0, late)])).toBe(1);
  expect(pick([offered(1), offered(2, 0, late)], { shown: 2 })).toBe(2);
  // Its price has just come back up: it can be joined, so nothing changes under the visitor.
  expect(pick([offered(1), offered(2, T - 10, late)], { shown: 2 })).toBe(2);
  for (const by of ['shown', 'wanted']) {
    // Somebody lowers its price.
    expect(pick([offered(1), offered(2, until)], { [by]: 2 })).toBe(1);
    // Both are low: the one that comes back sooner.
    expect(pick([offered(1, until - 300), offered(2, until)], { [by]: 2 })).toBe(1);
    expect(pick([offered(1, until), offered(2, until - 300)], { [by]: 2 })).toBe(2);
    // On one price there is nothing to gain.
    expect(pick([offered(4, until), offered(2, until, late)], { [by]: 2 })).toBe(2);
    // Something may have been sent to it.
    expect(pick([offered(1), offered(2, until)], { [by]: 2, free: false })).toBe(2);
    // Its last place is taken.
    expect(pick([offered(1), offered(2, 0, { participants: 7 })], { [by]: 2 })).toBe(1);
  }
  expect(pick([offered(1), offered(2, until)], { joining: 2 })).toBe(2);
});
