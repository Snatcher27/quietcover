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
        ? 'The round paid out, and you received all the cover you asked for.'
        : 'The round paid out. Buyers asked for more cover than the pool could hold, so yours was partly filled. You received that part, and the unused part of your premium.';
    }
    return received === 0n
      ? `There was no payout. Your premium of ${formatAmount(paid)} paid for being covered while the round ran.`
      : `There was no payout. Your cover was only partly filled, so the unused ${formatAmount(received)} of your premium came back.`;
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
    ? `There was no payout. You got your money back and earned ${formatAmount(received - paid)} from premiums.`
    : 'There was no payout. You got your money back. The premiums were too small to add to it.';
}
