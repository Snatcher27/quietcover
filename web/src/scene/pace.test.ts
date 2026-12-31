import { expect, test } from 'vitest';

import { nextThrift } from './pace';

const frames = (ms: number, count = 30) => Array.from({ length: count }, () => ms);

test('a phone held at 30 frames a second is not taken for a slow one', () => {
  expect(nextThrift(frames(16.7), 0)).toBe(0);
  expect(nextThrift(frames(33.4), 0)).toBe(0);
});

test('a device that cannot keep up gets less and less to do', () => {
  expect(nextThrift(frames(60), 0)).toBe(1);
  expect(nextThrift(frames(60), 1)).toBe(2);
  // Here every second frame is left out, so 67 ms is what a phone held at 30 a second gives at worst.
  expect(nextThrift(frames(66.8), 2)).toBe(2);
  expect(nextThrift(frames(120), 2)).toBe(3);
  expect(nextThrift(frames(120), 3)).toBe(3);
});

test('it decides after 30 frames, and leaves out the first few', () => {
  expect(nextThrift(frames(200, 29), 0)).toBeNull();
  expect(nextThrift([...frames(500, 6), ...frames(16.7, 24)], 0)).toBe(0);
});
