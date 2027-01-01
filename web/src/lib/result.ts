import { formatAmount } from './format';
import { Phase, type Round } from './roundStatus';

/** What a wallet put into a round, opened by its owner. */
export interface Stake {
  paid: bigint;
  /** The cover asked for. Zero for an investor. */
  cover: bigint;
  /** The money invested. Zero for a buyer. */
  deposit: bigint;
}

export const NOT_CHARGED = 'Nothing was charged and you are not in this round.';

/** How a round went for one wallet, once it has collected `received`. */
export function resultOf(
  { phase, triggered }: Pick<Round, 'phase' | 'triggered'>,
  { paid, cover, deposit }: Stake,
  received: bigint,
): string {
  if (paid === 0n) return NOT_CHARGED;
  if (phase === Phase.Cancelled) return 'The round was cancelled, so you got back exactly what you paid.';
  if (deposit === 0n) {
    if (triggered) {
      return received >= cover
        ? 'The round paid out, and you received all the protection you asked for.'
        : 'The round paid out. Buyers asked for more protection than investors could pay, so you got a part of it. You received that part, and what you paid for the rest.';
    }
    return received === 0n
      ? `There was no payout. The ${formatAmount(paid)} you paid kept you protected while the round ran.`
      : `There was no payout. You got only a part of the protection, so the ${formatAmount(received)} you paid for the rest came back.`;
  }
  if (triggered) {
    if (received < paid) {
      return `The round paid its buyers out of the money invested. You got back ${formatAmount(paid - received)} less than you put in.`;
    }
    return received === paid
      ? 'The round paid out. You got back what you put in.'
      : `The round paid out. You got back what you put in, and ${formatAmount(received - paid)} more.`;
  }
  return received > paid
    ? `There was no payout. You got your money back and earned ${formatAmount(received - paid)} from what buyers paid.`
    : 'There was no payout. You got your money back. What buyers paid was too small to add to it.';
}
