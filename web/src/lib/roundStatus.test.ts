import { expect, test } from 'vitest';

import { currentStep, isDemo, Phase, sourceHealth, statusOf, statusText, timerText, type Round } from './roundStatus';

const CUTOFF = 10_000;
const EXPIRY = 20_000;

const round = (changes: Partial<Round> = {}): Round => ({
  id: 0,
  coin: 'USDT',
  triggerPrice8: 97_000_000n,
  rateBps: 200,
  minAmount: 1_000_000n,
  maxAmount: 10_000_000_000n,
  maxParticipants: 20,
  cutoff: CUTOFF,
  expiry: EXPIRY,
  lowFor: 600,
  maxGap: 300,
  phase: Phase.Joining,
  participants: 4,
  lowSince: 0,
  lastReading: 0,
  triggered: false,
  sources: [
    { address: '0x0000000000000000000000000000000000000001', maxAge: 1_000, demo: false, price8: 1n, updatedAt: 1 },
  ],
  ...changes,
});

test.each([
  ['joining', { phase: Phase.Joining }, CUTOFF - 1, 'Open to join'],
  ['joining and full', { phase: Phase.Joining, participants: 20 }, CUTOFF - 1, 'Full'],
  ['joining, at the cutoff', { phase: Phase.Joining }, CUTOFF, 'Joining has ended'],
  ['closing', { phase: Phase.Closing }, CUTOFF + 1, 'Checking enough people joined'],
  ['active', { phase: Phase.Active }, EXPIRY - 1, 'Cover is running'],
  ['active, at expiry', { phase: Phase.Active }, EXPIRY, 'Cover has ended'],
  ['triggered', { phase: Phase.Triggered, triggered: true }, EXPIRY - 1, 'Payout triggered'],
  ['cancelled', { phase: Phase.Cancelled }, EXPIRY, 'Cancelled'],
  ['settled with a payout', { phase: Phase.Settled, triggered: true }, EXPIRY, 'Finished with a payout'],
  ['settled without one', { phase: Phase.Settled }, EXPIRY, 'Finished without a payout'],
] as const)('statusText when %s', (_name, changes, now, text) => {
  expect(statusText(round(changes), now)).toBe(text);
});

test('an open round says how long is left', () => {
  expect(statusOf(round(), CUTOFF - 125).detail).toBe('Joining closes in 2 minutes 5 seconds.');
});

test.each([Phase.Joining, Phase.Closing])(
  'phase %i says it will be cancelled once the low-price time no longer fits, as finishClosing does',
  (phase) => {
    const inTime = statusOf(round({ phase }), EXPIRY - 601).detail;
    const tooLate = statusOf(round({ phase }), EXPIRY - 600).detail;
    expect(inTime).not.toContain('cancelled');
    expect(tooLate).toContain('will be cancelled');
  },
);

test('currentStep follows the phase, not only the clock', () => {
  expect(currentStep(round(), CUTOFF - 1)).toBe('join');
  expect(currentStep(round({ phase: Phase.Closing }), CUTOFF + 1)).toBe('cover');
  expect(currentStep(round({ phase: Phase.Active }), EXPIRY - 1)).toBe('cover');
  expect(currentStep(round({ phase: Phase.Settled }), EXPIRY)).toBe('collect');
  expect(currentStep(round({ phase: Phase.Cancelled }), EXPIRY)).toBe('collect');
});

test('sourceHealth applies the same rules as the contract', () => {
  const source = { address: '0x0000000000000000000000000000000000000001', maxAge: 1_000, demo: false } as const;
  const price = { price8: 100_000_000n, updatedAt: 5_000 };
  expect(sourceHealth({ ...source, ...price }, 6_000)).toBe('fresh');
  expect(sourceHealth({ ...source, ...price }, 6_001)).toBe('stale');
  expect(sourceHealth({ ...source, ...price }, 4_940)).toBe('fresh');
  expect(sourceHealth({ ...source, ...price }, 4_939)).toBe('broken');
  expect(sourceHealth({ ...source, price8: 0n, updatedAt: 5_000 }, 5_000)).toBe('broken');
  expect(sourceHealth({ ...source, price8: 1n, updatedAt: 0 }, 500)).toBe('broken');
  expect(sourceHealth({ ...source, price8: null, updatedAt: null }, 5_000)).toBe('broken');
});

test('timerText says whether the low-price timer is running', () => {
  const active = { phase: Phase.Active, lastReading: 15_000 };
  expect(timerText(round(), 5_000)).toBe('Not running. It can start once cover is running.');
  expect(timerText(round({ ...active, lastReading: 0 }), 15_000)).toBe('Not running. No price has been checked yet.');
  expect(timerText(round(active), 15_010)).toBe('Not running. The last check was above $0.97.');
  expect(timerText(round({ ...active, lowSince: 14_800 }), 15_100)).toBe(
    'Running: low for 5 minutes of the 10 minutes needed.',
  );
  // One check ran past the time needed, but only the next one can trigger the payout.
  expect(timerText(round({ ...active, lowSince: 14_400 }), 15_100)).toBe(
    'Running: low for 10 minutes of the 10 minutes needed.',
  );
  // A gap longer than maxGap makes the next low check start again.
  expect(timerText(round({ ...active, lowSince: 14_800 }), 15_301)).toBe(
    'Interrupted: checks came too far apart, so the next low one starts it again.',
  );
  expect(timerText(round({ ...active, phase: Phase.Triggered, lowSince: 14_000 }), 15_100)).toBe(
    'Finished. The price stayed low for 10 minutes.',
  );
  expect(timerText(round({ phase: Phase.Settled }), EXPIRY)).toBe('Not running. This round is over.');
  expect(timerText(round({ ...active, lowSince: 14_800 }), EXPIRY)).toBe('Not running. This round is over.');
});

test('a round with any demo source is a demo round', () => {
  const [source] = round().sources;
  expect(isDemo(round())).toBe(false);
  expect(isDemo(round({ sources: [source!, { ...source!, demo: true }] }))).toBe(true);
});
