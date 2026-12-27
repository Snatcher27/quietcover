import { describe, expect, it } from 'vitest';

import { expectedPayouts, member, ONE, type Member } from '../../../test/model';
import { amountProblem, buyerGets, costOf, investorGets } from './choice';
import { formatAmount } from './format';

const UNIT = 1_000_000n;
const limits = { minAmount: UNIT, maxAmount: 10_000n * UNIT };

describe('amountProblem', () => {
  it('accepts both limits and what lies between', () => {
    for (const text of ['1', '10000', ' 250.5 ', '1.000001']) expect(amountProblem(text, limits)).toBeNull();
  });

  it.each([
    ['', 'Enter an amount.'],
    ['0.999999', 'The smallest amount in this round is 1.'],
    ['10000.000001', 'The largest amount in this round is 10,000.'],
    ['99999999999999999999', 'The largest amount in this round is 10,000.'],
    ['1,000', 'Write only a number, without commas, such as 1000 or 250.5.'],
    ['-5', 'Write only a number, without commas, such as 1000 or 250.5.'],
    ['1e3', 'Write only a number, without commas, such as 1000 or 250.5.'],
    ['1.0000001', 'Use at most 6 digits after the point.'],
  ])('refuses %j', (text, message) => {
    expect(amountProblem(text, limits)).toBe(message);
  });
});

/** A small generator with a seed, so that a failure can be repeated. */
function random(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
    return seed % below;
  };
}

describe("figures against the contract's formulas", () => {
  it('charges what the contract charges', () => {
    for (const amount of [UNIT, 1_234_567n, 1_000n * UNIT]) {
      expect(costOf('buy', amount, 200)).toBe(member(true, amount, 200n).paid);
      expect(costOf('invest', amount, 200)).toBe(member(false, amount, 200n).paid);
    }
  });

  it("matches the design's example", () => {
    expect(buyerGets(1_000n * UNIT, 200, ONE)).toEqual({ quiet: 0n, payout: 1_000n * UNIT });
    expect(buyerGets(1_000n * UNIT, 200, ONE / 2n)).toEqual({ quiet: 10n * UNIT, payout: 510n * UNIT });
    const { quiet, payout } = investorGets(1_000n * UNIT, 200);
    expect(quiet.map(formatAmount)).toEqual(['1,000', '1,020']);
    expect(payout.map(formatAmount)).toEqual(['19.958496', '1,000']);
  });

  it('covers what every member gets in any round', () => {
    const next = random(7);
    const seen = { full: 0, partly: 0 };
    for (let round = 0; round < 3_000; round++) {
      const rate = [1, 50, 200, 777, 1_000][next(5)]!;
      // A premium must be at least one unit before rounding up, as createRound demands.
      const min = 10_000n;
      const amount = () => min + BigInt(next(2) ? next(2_000_000_000) : next(5_000_000));
      const people = (count: number, buyer: boolean) =>
        Array.from({ length: count }, () => member(buyer, amount(), BigInt(rate)));
      const members: Member[] = [...people(3 + next(6), true), ...people(3 + next(6), false)];
      const quiet = expectedPayouts(members, BigInt(rate), false);
      const payout = expectedPayouts(members, BigInt(rate), true);
      seen[quiet.fill === ONE ? 'full' : 'partly']++;
      const capital = members.reduce((sum, { isBuyer, paid }) => sum + (isBuyer ? 0n : paid), 0n);

      members.forEach(({ isBuyer, amount: asked, paid }, i) => {
        if (isBuyer) {
          expect(buyerGets(asked, rate, quiet.fill)).toEqual({ quiet: quiet.payouts[i], payout: payout.payouts[i] });
          return;
        }
        // Premiums are rounded up by less than one unit for each buyer, which this pool feels in full.
        const rounding = (paid * BigInt(members.length)) / capital + paid / ONE + 2n;
        const range = investorGets(paid, rate);
        expect(quiet.payouts[i]).toBeGreaterThanOrEqual(range.quiet[0]);
        expect(quiet.payouts[i]).toBeLessThanOrEqual(range.quiet[1] + rounding);
        expect(payout.payouts[i]).toBeGreaterThanOrEqual(range.payout[0] - rounding);
        expect(payout.payouts[i]).toBeLessThanOrEqual(range.payout[1]);
      });
    }
    expect(Math.min(seen.full, seen.partly)).toBeGreaterThan(300);
  });
});
