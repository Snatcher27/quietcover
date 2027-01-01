import { expect, test } from 'vitest';

import {
  canCloseEarly,
  currentStep,
  isDemo,
  joinPause,
  Phase,
  sourceHealth,
  statusOf,
  statusText,
  timerText,
  type Round,
} from './roundStatus';

const CUTOFF = 10_000;
const EXPIRY = 20_000;

const round = (changes: Partial<Round> = {}): Round => ({
  id: 0,
  readAt: 0,
  coin: 'USDT',
  triggerPrice8: 97_000_000n,
  joinPrice8: 99_000_000n,
  rateBps: 200,
  minAmount: 1_000_000n,
  maxAmount: 10_000_000_000n,
  maxParticipants: 20,
  cutoff: CUTOFF,
  expiry: EXPIRY,
  lowFor: 600,
  maxGap: 300,
  closeWhenFull: false,
  phase: Phase.Joining,
  participants: 4,
  lowSince: 0,
  lastReading: 0,
  triggered: false,
  sources: [
    {
      address: '0x0000000000000000000000000000000000000001',
      maxAge: 1_000,
      demo: false,
      price8: 100_000_000n,
      updatedAt: 1,
      readAt: 1,
    },
  ],
  ...changes,
});

test.each([
  ['joining', { phase: Phase.Joining }, CUTOFF - 1, 'Open to join'],
  ['joining and full', { phase: Phase.Joining, participants: 20 }, CUTOFF - 1, 'Full'],
  ['joining, at the cutoff', { phase: Phase.Joining, readAt: CUTOFF }, CUTOFF, 'Joining has ended'],
  ['closing', { phase: Phase.Closing }, CUTOFF + 1, 'Checking enough people joined'],
  ['active', { phase: Phase.Active }, EXPIRY - 1, 'Protection is running'],
  ['active, at expiry', { phase: Phase.Active, readAt: EXPIRY }, EXPIRY, 'Protection has ended'],
  ['triggered', { phase: Phase.Triggered, triggered: true }, EXPIRY - 1, 'Paying out'],
  ['cancelled', { phase: Phase.Cancelled }, EXPIRY, 'Cancelled'],
  ['settled with a payout', { phase: Phase.Settled, triggered: true }, EXPIRY, 'Finished with a payout'],
  ['settled without one', { phase: Phase.Settled }, EXPIRY, 'Finished without a payout'],
] as const)('statusText when %s', (_name, changes, now, text) => {
  expect(statusText(round(changes), now)).toBe(text);
});

// The clock runs on between reads, and what happened on the chain since the last one is not known.
test('an ended round claims no payout only once that was read after expiry', () => {
  const active = { phase: Phase.Active, readAt: EXPIRY - 1 };
  expect(statusOf(round(active), EXPIRY)).toMatchObject({
    label: 'Protection has ended',
    detail: 'The result is being confirmed.',
  });
  expect(statusOf(round({ ...active, readAt: EXPIRY }), EXPIRY).detail).toContain('There was no payout.');
});

test('what comes after joining is said only once it was read after the cutoff', () => {
  expect(statusOf(round({ readAt: CUTOFF - 1 }), EXPIRY).detail).toBe('The result is being confirmed.');
  expect(statusOf(round({ phase: Phase.Closing, readAt: CUTOFF }), EXPIRY).detail).not.toContain('cancelled');
});

test('a demo payout is never told as a move of the real coin', () => {
  const triggered = { phase: Phase.Triggered, triggered: true, lowSince: 14_000, lastReading: 15_000 };
  const [source] = round().sources;
  const demo = round({ ...triggered, sources: [{ ...source!, demo: true }] });
  expect(statusOf(demo, 15_100).detail).toMatch(/^The demo price stayed at or below \$0\.97 for long enough\./);
  expect(statusOf(round(triggered), 15_100).detail).toMatch(/^USDT stayed at or below/);
  expect(timerText(demo, 15_100)).toBe('Finished. The demo price stayed low for 10 minutes.');
});

test('an open round says how long is left', () => {
  expect(statusOf(round(), CUTOFF - 125).detail).toBe('Joining closes in 2 minutes 5 seconds.');
});

test.each([Phase.Joining, Phase.Closing])(
  'phase %i says it will be cancelled once the low-price time no longer fits, as finishClosing does',
  (phase) => {
    const inTime = statusOf(round({ phase, readAt: EXPIRY - 601 }), EXPIRY - 601).detail;
    const tooLate = statusOf(round({ phase, readAt: EXPIRY - 600 }), EXPIRY - 600).detail;
    expect(inTime).not.toContain('cancelled');
    expect(tooLate).toContain('will be cancelled');
  },
);

test('currentStep never says that cover runs when it does not', () => {
  expect(currentStep(round(), CUTOFF - 1)).toBe('join');
  expect(currentStep(round(), CUTOFF)).toBe('check');
  expect(currentStep(round({ phase: Phase.Closing }), CUTOFF + 1)).toBe('check');
  expect(currentStep(round({ phase: Phase.Active }), EXPIRY - 1)).toBe('cover');
  expect(currentStep(round({ phase: Phase.Active }), EXPIRY)).toBe('settling');
  expect(currentStep(round({ phase: Phase.Triggered }), EXPIRY - 1)).toBe('settling');
  expect(currentStep(round({ phase: Phase.Settled }), EXPIRY)).toBe('collect');
  expect(currentStep(round({ phase: Phase.Cancelled }), EXPIRY)).toBe('collect');
});

test('sourceHealth applies the same rules as the contract, at the time the price was read', () => {
  const source = { address: '0x0000000000000000000000000000000000000001', maxAge: 1_000, demo: false } as const;
  const price = { price8: 100_000_000n, updatedAt: 5_000 };
  expect(sourceHealth({ ...source, ...price, readAt: 6_000 })).toBe('fresh');
  expect(sourceHealth({ ...source, ...price, readAt: 6_001 })).toBe('stale');
  expect(sourceHealth({ ...source, ...price, readAt: 4_940 })).toBe('fresh');
  expect(sourceHealth({ ...source, ...price, readAt: 4_939 })).toBe('broken');
  expect(sourceHealth({ ...source, price8: 0n, updatedAt: 5_000, readAt: 5_000 })).toBe('broken');
  expect(sourceHealth({ ...source, price8: 1n, updatedAt: 0, readAt: 500 })).toBe('broken');
  expect(sourceHealth({ ...source, price8: null, updatedAt: null, readAt: 5_000 })).toBe('broken');
});

test('timerText says whether the low-price timer is running, as far as the checks on the chain show', () => {
  const active = { phase: Phase.Active, lastReading: 15_000, readAt: 15_100 };
  const now = 15_110;
  expect(timerText(round(), 5_000)).toBe('Not running. It can start once protection is running.');
  expect(timerText(round({ ...active, lastReading: 0 }), now)).toBe('Not running. No price has been checked yet.');
  expect(timerText(round(active), now)).toBe('Not running. The last check was above $0.97.');
  expect(timerText(round({ ...active, lowSince: 14_700 }), now)).toBe(
    'Running: low for 5 minutes of the 10 minutes needed, at the last check.',
  );
  expect(timerText(round({ ...active, lowSince: 15_000 }), now)).toBe(
    'Running: it started at the last check, and needs 10 minutes.',
  );
  // A gap longer than maxGap makes the next low check start again. The clock alone cannot show one.
  const quiet = { ...active, lowSince: 14_700 };
  expect(timerText(round({ ...quiet, readAt: 15_300 }), 16_000)).toContain('Running');
  expect(timerText(round({ ...quiet, readAt: 15_301 }), 16_000)).toBe(
    'Interrupted: checks came too far apart, so the next low one starts it again.',
  );
  expect(timerText(round({ ...active, phase: Phase.Triggered, lowSince: 14_000 }), now)).toBe(
    'Finished. The price stayed low for 10 minutes.',
  );
  expect(timerText(round({ phase: Phase.Settled }), EXPIRY)).toBe('Not running. This round is over.');
  expect(timerText(round(quiet), EXPIRY)).toBe('Not running. This round is over.');
});

test('a round with any demo source is a demo round', () => {
  const [source] = round().sources;
  expect(isDemo(round())).toBe(false);
  expect(isDemo(round({ sources: [source!, { ...source!, demo: true }] }))).toBe(true);
});

const at = (now: number, source: Partial<Round['sources'][number]>, part: Partial<Round> = {}) => {
  const [only] = round().sources;
  return round({ readAt: now, sources: [{ ...only!, updatedAt: now, readAt: now, ...source }], ...part });
};

test('joining is paused at the join price or below, and goes on one unit above', () => {
  expect(joinPause(at(500, { price8: 99_000_001n }), 500)).toBeNull();
  expect(joinPause(at(500, { price8: 99_000_000n }), 500)).toMatchObject({ reason: 'low', until: null });
  expect(statusOf(at(500, { price8: 99_000_000n }), 500)).toEqual({
    tone: 'waiting',
    label: 'Joining is paused',
    detail: 'USDT is at $0.99, and nobody can join at or below $0.99. It opens again once the price is higher.',
  });
});

test('nobody joins on a price that is out of date or missing', () => {
  expect(joinPause(at(5_000, { updatedAt: 4_000 }), 5_000)).toBeNull();
  expect(joinPause(at(5_001, { updatedAt: 4_000 }), 5_001)).toMatchObject({ reason: 'stale' });
  expect(statusOf(at(5_001, { updatedAt: 4_000 }), 5_001).detail).toBe(
    'The USDT price is out of date, and nobody can join without a fresh one. It opens again once the source updates.',
  );
  expect(joinPause(at(500, { price8: null }), 500)).toMatchObject({ reason: 'broken' });
  expect(statusOf(at(500, { price8: null }), 500).detail).toContain('gives no usable price');
});

test('one low source is enough to pause joining', () => {
  const [good] = at(500, {}).sources;
  const [low] = at(500, { price8: 90_000_000n }).sources;
  expect(joinPause(at(500, {}, { sources: [good!, low!] }), 500)).toMatchObject({ reason: 'low', source: low });
});

test('the pause of a dropped demo price ends when the chain has surely passed the end of the drop', () => {
  const dropped = at(500, { price8: 90_000_000n, demo: true, droppedUntil: 1_000 });
  expect(joinPause(dropped, 500)).toMatchObject({ reason: 'low', price8: 90_000_000n, until: 1_005 });
  expect(statusOf(dropped, 500).detail).toBe(
    'Someone dropped the demo price to $0.90, and nobody can join at or below $0.99. It opens again in 8 minutes 25 seconds.',
  );
  // The clock of this page may be 5 seconds ahead.
  expect(joinPause(dropped, 1_004)).toMatchObject({ until: 1_005 });
  expect(joinPause(dropped, 1_005)).toBeNull();
  expect(joinPause(at(1_000, { demo: true, droppedUntil: 1_000 }), 1_000)).toBeNull();
  // Then it is too late.
  expect(statusOf({ ...dropped, cutoff: 1_005 }, 500).detail).toContain('Joining closes before that.');
});

test('a full round that says so can be closed at once, and one place short it cannot', () => {
  const full = { participants: 20, closeWhenFull: true };
  expect(canCloseEarly(round(full))).toBe(true);
  expect(canCloseEarly(round({ ...full, participants: 19 }))).toBe(false);
  expect(canCloseEarly(round({ ...full, closeWhenFull: false }))).toBe(false);
  expect(canCloseEarly(round({ ...full, phase: Phase.Closing }))).toBe(false);
  expect(statusOf(round(full), 5)).toEqual({
    tone: 'waiting',
    label: 'Full',
    detail: 'Every place is taken, so joining can be closed now.',
  });
  expect(currentStep(round(full), 5)).toBe('check');
  expect(currentStep(round({ ...full, closeWhenFull: false }), 5)).toBe('join');
});
