import { expect, test } from 'vitest';

import { Phase } from './roundStatus';
import { resultOf } from './result';

const UNIT = 1_000_000n;
const paidOut = { phase: Phase.Settled, triggered: true };
const quiet = { phase: Phase.Settled, triggered: false };
const cancelled = { phase: Phase.Cancelled, triggered: false };
const buyer = { paid: 10n * UNIT, cover: 500n * UNIT, deposit: 0n };
const investor = { paid: 5_000n * UNIT, cover: 0n, deposit: 5_000n * UNIT };

test('a wallet that paid nothing is told so, whatever happened to the round', () => {
  for (const round of [paidOut, quiet, cancelled]) {
    expect(resultOf(round, { paid: 0n, cover: 0n, deposit: 0n }, 0n)).toBe(
      'Nothing was charged and you are not in this round.',
    );
  }
});

test('a cancelled round gives back what was paid', () => {
  expect(resultOf(cancelled, buyer, 10n * UNIT)).toBe(
    'The round was cancelled, so you got back exactly what you paid.',
  );
});

test('a buyer is told what the cover paid, and why it can be less than asked for', () => {
  expect(resultOf(paidOut, buyer, 500n * UNIT)).toBe(
    'The round paid out, and you received all the protection you asked for.',
  );
  expect(resultOf(paidOut, buyer, 255n * UNIT)).toBe(
    'The round paid out. Buyers asked for more protection than investors could pay, so you got a part of it. You received that part, and what you paid for the rest.',
  );
});

test('a buyer in a round without a payout is told what the premium was for', () => {
  expect(resultOf(quiet, buyer, 0n)).toBe(
    'There was no payout. The 10 you paid kept you protected while the round ran.',
  );
  expect(resultOf(quiet, buyer, 5n * UNIT)).toBe(
    'There was no payout. You got only a part of the protection, so the 5 you paid for the rest came back.',
  );
});

test('an investor is told the gain or the loss, never only the amount received', () => {
  expect(resultOf(paidOut, investor, 4_509_887_695n)).toBe(
    'The round paid its buyers out of the money invested. You got back 490.112305 less than you put in.',
  );
  expect(resultOf(quiet, investor, 5_009_994_506n)).toBe(
    'There was no payout. You got your money back and earned 9.994506 from what buyers paid.',
  );
  expect(resultOf(quiet, investor, 5_000n * UNIT)).toBe(
    'There was no payout. You got your money back. What buyers paid was too small to add to it.',
  );
  expect(resultOf(paidOut, investor, 5_000n * UNIT)).toBe('The round paid out. You got back what you put in.');
});
