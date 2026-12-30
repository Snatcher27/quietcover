// What a visitor chooses, a side and an amount, and what it can lead to. The figures use the
// contract's own rounding; `choice.test.ts` checks them against its formulas.
import { formatAmount, parseAmount, premiumFor } from './format';
import type { Round } from './roundStatus';

export type Side = 'buy' | 'invest';

/** A share of 1, as the contract scales it. */
export const ONE = 1n << 14n;

/** Why the amount typed cannot be used, or `null` if it can. */
export function amountProblem(text: string, limits: Pick<Round, 'minAmount' | 'maxAmount'>): string | null {
  const [, whole, digits] = /^(\d+)(?:\.(\d+))?$/.exec(text.trim()) ?? [];
  if (text.trim() === '') return 'Enter an amount.';
  if (whole === undefined) return 'Write only a number, without commas, such as 1000 or 250.5.';
  if (digits && digits.length > 6) return 'Use at most 6 digits after the point.';
  const amount = parseAmount(text);
  // A plain number that cannot be read is larger than any amount the contract can hold.
  if (amount === null || amount > limits.maxAmount) {
    return `The largest amount in this round is ${formatAmount(limits.maxAmount)}.`;
  }
  return amount < limits.minAmount ? `The smallest amount in this round is ${formatAmount(limits.minAmount)}.` : null;
}

/** What joining charges. */
export const costOf = (side: Side, amount: bigint, rateBps: number) =>
  side === 'buy' ? premiumFor(amount, rateBps) : amount;

/** What a buyer gets if `fill` (of `ONE`) of the cover asked for is filled, without and with a payout. */
export function buyerGets(cover: bigint, rateBps: number, fill: bigint) {
  const unused = (premiumFor(cover, rateBps) * (ONE - fill)) / ONE;
  return { quiet: unused, payout: unused + (cover * fill) / ONE };
}

/**
 * The least and the most an investor gets, without and with a payout. Where in between depends on
 * sealed totals. They are the ends for a round of any size: no cover bought, and all the money
 * covering buyers. Rounding can move a result past them by a few millionths, so call them "about".
 */
export function investorGets(deposit: bigint, rateBps: number) {
  const rate = BigInt(rateBps);
  return {
    quiet: [deposit, deposit + (deposit * rate) / 10_000n],
    payout: [(deposit * ((rate * ONE) / 10_000n)) / ONE, deposit],
  } as const;
}

/** What is typed, as it is typed. Never stored anywhere, so a reload starts it afresh. */
export interface Choice {
  side: Side | null;
  amount: string;
}

export const NO_CHOICE: Choice = { side: null, amount: '' };

/** The choice, once it is complete and the round takes it. */
export function madeChoice({ side, amount: text }: Choice, limits: Pick<Round, 'minAmount' | 'maxAmount'>) {
  const amount = amountProblem(text, limits) ? null : parseAmount(text);
  return side && amount !== null ? { side, amount } : null;
}
