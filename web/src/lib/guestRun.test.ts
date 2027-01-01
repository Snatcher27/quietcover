import { expect, test } from 'vitest';

import { goesOn, parsePress, partOf, toStored, USUAL, type Press } from './guestRun';

const NOW = 1_800_000_000_000;
const press = (part: Press['part'], round = 4, amount: string | null = USUAL): Press => ({
  part,
  round,
  amount,
  at: NOW,
});

test('the eight steps of the demo are three presses', () => {
  expect([1, 2, 3, 4, 5, 6, 7, 8].map(partOf)).toEqual([1, 1, 1, 1, 2, 2, 2, 3]);
});

test('a press covers its own steps, and no others', () => {
  const covered = (one: Press | null, round = 4) => [1, 2, 3, 5, 8].filter((number) => goesOn(one, number, round));
  expect(covered(null)).toEqual([]);
  expect(covered(press(1))).toEqual([1, 2, 3]);
  // Another round, if someone else has taken the place in the first one.
  expect(covered(press(1), 5)).toEqual([1, 2, 3]);
  expect(covered(press(2))).toEqual([5]);
  expect(covered(press(3))).toEqual([8]);
  expect(covered(press(2), 5)).toEqual([]);
  expect(covered(press(3), 5)).toEqual([]);
});

test('what was begun goes on without a press: closing, and the checks while the timer runs', () => {
  for (const number of [4, 6, 7])
    for (const one of [null, press(1), press(2, 9)]) expect(goesOn(one, number, 4)).toBe(true);
});

test('a press outlives a reload for an hour, and an amount is never written down', () => {
  expect(parsePress(toStored(press(2)), NOW + 3_599_000)).toEqual(press(2));
  expect(parsePress(toStored(press(2)), NOW + 3_601_000)).toBeNull();
  const own = toStored(press(1, 4, '4321'));
  expect(own).not.toContain('4321');
  expect(parsePress(own, NOW)).toEqual(press(1, 4, null));
  // So nobody joins with another amount than the one chosen.
  expect(goesOn(parsePress(own, NOW), 3, 4)).toBe(false);
  for (const text of [null, '', '{', '7', '{"part":4,"at":1,"round":1}', '{"part":1}'])
    expect(parsePress(text, NOW)).toBeNull();
});
