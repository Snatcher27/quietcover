// What QuietCover must pay, computed in the clear.

export const ONE = 1n << 14n;

/** `amount` is what was asked for. `paid` is zero for an amount out of range. */
export interface Member {
  isBuyer: boolean;
  amount: bigint;
  paid: bigint;
}

/** A member who pays: a buyer the premium, rounded up, and an investor the whole amount. */
export function member(isBuyer: boolean, amount: bigint, rateBps: bigint): Member {
  return { isBuyer, amount, paid: isBuyer ? (amount * rateBps + 9_999n) / 10_000n : amount };
}

/** How far premiums are shifted up to work out an untriggered round's gain: rate x 2^shift <= 10,000. */
export function gainShift(rateBps: bigint): bigint {
  let shift = 0n;
  while (rateBps << (shift + 1n) <= 10_000n) shift++;
  return shift;
}

/**
 * What each member of a settled round must be paid. `payRate` is what the contract keeps: in a
 * triggered round what each unit of capital becomes, scaled by 2^14, and otherwise what it gains,
 * scaled by 2^(14 + shift).
 */
export function expectedPayouts(members: readonly Member[], rateBps: bigint, triggered: boolean) {
  const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
  const buyers = members.filter((m) => m.isBuyer && m.paid > 0n);
  const capital = sum(members.filter((m) => !m.isBuyer).map((m) => m.paid));
  const asked = sum(buyers.map((m) => m.amount));
  const premiums = sum(buyers.map((m) => m.paid));
  const fill = asked > capital ? (capital * ONE) / asked : ONE;
  const kept = (premiums * fill) / ONE;
  const shift = gainShift(rateBps);
  const payRate = triggered
    ? ((capital + kept - (asked * fill) / ONE) * ONE) / capital
    : ((kept << shift) * ONE) / capital;

  const payouts = members.map((m) => {
    if (m.paid === 0n) return 0n;
    if (m.isBuyer) return (m.paid * (ONE - fill)) / ONE + (triggered ? (m.amount * fill) / ONE : 0n);
    return triggered ? (m.paid * payRate) / ONE : m.paid + (m.paid * payRate) / (ONE << shift);
  });
  return { fill, payRate, payouts, total: sum(payouts), paid: sum(members.map((m) => m.paid)) };
}
