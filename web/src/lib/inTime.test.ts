import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { inTime } from './inTime';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('what comes in time is passed on, also when it is an error', async () => {
  expect(await inTime(Promise.resolve(7), 1_000)).toBe(7);
  await expect(inTime(Promise.reject(new Error('no')), 1_000)).rejects.toThrow('no');
  expect(vi.getTimerCount()).toBe(0);
});

test('what never comes is given up on', async () => {
  const waiting = expect(inTime(new Promise(() => undefined), 1_000)).rejects.toThrow('No answer in time');
  await vi.advanceTimersByTimeAsync(1_000);
  await waiting;
});
