import { expect, test } from 'vitest';

import {
  formatAbout,
  formatAmount,
  formatDuration,
  formatPrice,
  formatRate,
  formatTbnb,
  formatTime,
  parseAmount,
  premiumFor,
  timeLeft,
} from './format';

test('parseAmount accepts whole and decimal amounts, as units of 6 decimals', () => {
  expect(parseAmount('1000')).toBe(1_000_000_000n);
  expect(parseAmount('0.5')).toBe(500_000n);
  expect(parseAmount(' 0.000001 ')).toBe(1n);
  expect(parseAmount('0')).toBe(0n);
});

test.each(['', '   ', '-1', 'abc', '0.0000001', '1e3', '1,000', '1.', '.5', '1.2.3', '0x10', '+1'])(
  'parseAmount rejects %j',
  (text) => {
    expect(parseAmount(text)).toBeNull();
  },
);

test('parseAmount rejects what does not fit the 64 bits the contract encrypts', () => {
  expect(parseAmount('18446744073709.551615')).toBe(2n ** 64n - 1n);
  expect(parseAmount('18446744073709.551616')).toBeNull();
});

test('formatAmount groups thousands and never drops a digit that counts', () => {
  expect(formatAmount(1_000_000_000n)).toBe('1,000');
  expect(formatAmount(500_000n)).toBe('0.5');
  expect(formatAmount(1n)).toBe('0.000001');
  expect(formatAmount(0n)).toBe('0');
  expect(formatAmount(1_234_567_890_123n)).toBe('1,234,567.890123');
});

test('formatPrice shows the exact price, so it never looks at the trigger when it is not', () => {
  expect(formatPrice(100_000_000n)).toBe('$1.00');
  expect(formatPrice(97_000_000n)).toBe('$0.97');
  expect(formatPrice(97_000_001n)).toBe('$0.97000001');
  expect(formatPrice(99_920_070n)).toBe('$0.9992007');
});

test('formatRate turns basis points into a percentage', () => {
  expect(formatRate(200)).toBe('2%');
  expect(formatRate(25)).toBe('0.25%');
});

test('premiumFor rounds up like the contract', () => {
  expect(premiumFor(1_000_000_000n, 200)).toBe(20_000_000n);
  expect(premiumFor(1_000_001n, 200)).toBe(20_001n);
});

test('formatDuration writes exact lengths in words', () => {
  expect(formatDuration(21_600)).toBe('6 hours');
  expect(formatDuration(3_600)).toBe('1 hour');
  expect(formatDuration(90)).toBe('1 minute 30 seconds');
  expect(formatDuration(93_600)).toBe('1 day 2 hours');
  expect(formatDuration(0)).toBe('0 seconds');
});

test('timeLeft keeps the two largest units and never goes below zero', () => {
  expect(timeLeft(2 * 86_400 + 3 * 3_600 + 59 * 60)).toBe('2 days 3 hours');
  expect(timeLeft(3_600 + 5 * 60 + 9)).toBe('1 hour 5 minutes');
  expect(timeLeft(125)).toBe('2 minutes 5 seconds');
  expect(timeLeft(120)).toBe('2 minutes 0 seconds');
  expect(timeLeft(5)).toBe('5 seconds');
  expect(timeLeft(-5)).toBe('0 seconds');
});

test('formatTime names the year and the time zone', () => {
  expect(formatTime(1_798_616_152, 'UTC')).toBe('30 Dec 2026, 07:35 UTC');
});

test('approximate amounts have at most 2 decimals', () => {
  expect(formatAbout(19_958_496n)).toBe('19.96');
  expect(formatAbout(1_020_000_017n)).toBe('1,020');
});

test('fees are rounded so that they are never understated, and a balance never overstated', () => {
  expect(formatTbnb(281_000_000_000_001n, 'up')).toBe('0.00029');
  expect(formatTbnb(289_999_999_999_999n, 'down')).toBe('0.00028');
  expect(formatTbnb(0n, 'down')).toBe('0');
});
