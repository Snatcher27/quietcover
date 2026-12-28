import { expect, test } from 'vitest';

import { isDone, nextStep } from './nextStep';
import { Phase, type PriceSource, type Round } from './roundStatus';

const CUTOFF = 10_000;
const EXPIRY = 20_000;
const WEEK = 7 * 86_400;

/** A round read at `at`, whose price was updated 10 seconds before. */
function round(at: number, part: Partial<Round> = {}, source: Partial<PriceSource> = {}): Round {
  return {
    id: 1,
    readAt: at,
    coin: 'USDT',
    triggerPrice8: 97_000_000n,
    joinPrice8: 99_000_000n,
    rateBps: 200,
    minAmount: 1n,
    maxAmount: 10n,
    maxParticipants: 6,
    cutoff: CUTOFF,
    expiry: EXPIRY,
    lowFor: 600,
    maxGap: 300,
    closeWhenFull: false,
    phase: Phase.Active,
    participants: 6,
    lowSince: 0,
    lastReading: at - 10,
    triggered: false,
    sources: [
      {
        address: '0x00000000000000000000000000000000000000a1',
        maxAge: 300,
        demo: true,
        price8: 99_000_000n,
        updatedAt: at - 10,
        readAt: at,
        ...source,
      },
    ],
    ...part,
  };
}
const step = (value: Round, now = value.readAt) => nextStep(value, now);

test('joining can be closed from the cutoff on, once the chain has got there', () => {
  const joining = { phase: Phase.Joining };
  expect(step(round(CUTOFF - 1, joining))).toBeNull();
  expect(step(round(CUTOFF, joining))).toBe('close');
  // This device's clock alone is not enough.
  expect(step(round(CUTOFF - 5, joining), CUTOFF + 5)).toBeNull();
});

test('a closing round can be finished, also when too little time is left', () => {
  expect(step(round(CUTOFF + 1, { phase: Phase.Closing }))).toBe('finish');
  expect(step(round(EXPIRY + 1, { phase: Phase.Closing }))).toBe('finish');
});

test('a round that never finished closing can be cancelled exactly 7 days after expiry', () => {
  for (const [phase, before] of [
    [Phase.Joining, 'close'],
    [Phase.Closing, 'finish'],
  ] as const) {
    expect(step(round(EXPIRY + WEEK - 1, { phase }))).toBe(before);
    expect(step(round(EXPIRY + WEEK, { phase }))).toBe('cancel');
  }
  expect(step(round(EXPIRY + WEEK, { phase: Phase.Active }))).toBe('settle');
});

test('an active round is settled from expiry on, and nothing is offered just before', () => {
  expect(step(round(EXPIRY - 1))).toBeNull();
  // Expired by this device's clock, but not yet on the chain.
  expect(step(round(EXPIRY - 5, { lastReading: 0 }), EXPIRY + 5)).toBeNull();
  // A reading would arrive after expiry, and be refused.
  expect(step(round(EXPIRY - 10, { lastReading: 0 }))).toBeNull();
  expect(step(round(EXPIRY - 60, { lastReading: 0 }))).toBe('observe');
  expect(step(round(EXPIRY))).toBe('settle');
});

test('a triggered round is settled, and a finished one needs nothing', () => {
  expect(step(round(CUTOFF + 1, { phase: Phase.Triggered }))).toBe('settle');
  expect(step(round(EXPIRY, { phase: Phase.Settled }))).toBeNull();
  expect(step(round(EXPIRY + WEEK, { phase: Phase.Cancelled }))).toBeNull();
});

test('the price is checked when that would change something, or half the allowed gap has passed', () => {
  const at = 15_000;
  const low = { price8: 97_000_000n };
  expect(step(round(at, { lastReading: 0 }))).toBe('observe');
  expect(step(round(at))).toBeNull();
  expect(step(round(at, { lastReading: at - 149 }))).toBeNull();
  expect(step(round(at, { lastReading: at - 150 }))).toBe('observe');
  // The price has crossed the trigger, one way or the other.
  expect(step(round(at, {}, low))).toBe('observe');
  expect(step(round(at, { lowSince: at - 100 }))).toBe('observe');
  // The timer is running, and then full.
  expect(step(round(at, { lowSince: at - 599 }, low))).toBeNull();
  expect(step(round(at, { lowSince: at - 600 }, low))).toBe('observe');
});

test('a price that the contract would refuse is never offered for reading', () => {
  const due = { lastReading: 0 };
  const at = 15_000;
  expect(step(round(at, due, { price8: null, updatedAt: null }))).toBeNull();
  expect(step(round(at, due, { price8: 0n }))).toBeNull();
  expect(step(round(at, due, { updatedAt: at + 61 }))).toBeNull();
  expect(step(round(at, due, { updatedAt: at + 60 }))).toBe('observe');
  expect(step(round(at, due, { updatedAt: at - 301 }))).toBeNull();
  // It is still fresh now, but not by the time a transaction arrives.
  expect(step(round(at, due, { updatedAt: at - 299 }))).toBeNull();
  expect(step(round(at, due, { updatedAt: at - 200 }))).toBe('observe');
  expect(step({ ...round(at, due), sources: [] })).toBeNull();
});

test('a step counts as done only when the chain shows that a transaction did it', () => {
  const joining = round(CUTOFF, { phase: Phase.Joining });
  expect(isDone('close', joining)).toBe(false);
  for (const phase of [Phase.Closing, Phase.Active, Phase.Cancelled])
    expect(isDone('close', { ...joining, phase })).toBe(true);
  expect(isDone('finish', { ...joining, phase: Phase.Closing })).toBe(false);
  expect(isDone('finish', { ...joining, phase: Phase.Active })).toBe(true);
  expect(isDone('cancel', { ...joining, phase: Phase.Closing })).toBe(false);
  expect(isDone('cancel', { ...joining, phase: Phase.Cancelled })).toBe(true);
  for (const phase of [Phase.Active, Phase.Triggered]) expect(isDone('settle', { ...joining, phase })).toBe(false);
  expect(isDone('settle', { ...joining, phase: Phase.Settled })).toBe(true);
});

test('a price check counts as done after a newer reading, not when the price went stale or cover ended', () => {
  const before = round(15_000, { lastReading: 14_000 });
  expect(isDone('observe', { ...before, lastReading: 14_990 }, before)).toBe(true);
  expect(isDone('observe', round(15_000, { lastReading: 14_000 }, { updatedAt: 14_000 }), before)).toBe(false);
  expect(isDone('observe', round(EXPIRY, { lastReading: 14_000 }), before)).toBe(false);
  expect(isDone('observe', { ...before, phase: Phase.Settled }, before)).toBe(false);
  // Without an earlier look, only a payout says that a reading made this one needless.
  expect(isDone('observe', { ...before, lastReading: 14_990 })).toBe(false);
  expect(isDone('observe', { ...before, phase: Phase.Triggered, triggered: true })).toBe(true);
});

test('a full round can be closed before the cutoff only if its terms say so', () => {
  const joining = { phase: Phase.Joining, participants: 6, maxParticipants: 6 };
  expect(step(round(100, { ...joining, closeWhenFull: true }))).toBe('close');
  expect(step(round(100, { ...joining, closeWhenFull: true, participants: 5 }))).toBeNull();
  expect(step(round(100, joining))).toBeNull();
});
