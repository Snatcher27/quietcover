// The rounds and the wallet that show a newcomer the most.
import type { Address, Hex } from 'viem';

import { ADDRESSES, OWN_EXAMPLE } from './config';
import { currentStep, type Round } from './roundStatus';

export interface OwnExample {
  quietCover: Address;
  round: number;
  who: Address;
  cover: bigint;
  deposit: bigint;
  paid: bigint;
  received: bigint;
  /** The references that the contract stores in place of these amounts. */
  sealed: { paid: Hex; cover: Hex; deposit: Hex; payout: Hex };
  /** How long the price had to stay low in this round, what it fell to, and when it was checked: in seconds after the first check. */
  lowFor: number;
  dropped8: bigint;
  checks: readonly number[];
}

/** What we recorded about one of our own wallets in this round, if anything. */
export const ownExample = (round: number): OwnExample | null =>
  OWN_EXAMPLE?.quietCover === ADDRESSES.quietCover && OWN_EXAMPLE.round === round ? OWN_EXAMPLE : null;

/** A finished round that people joined: the one with our own example, or else the newest. */
export function finishedRound(rounds: readonly Round[], now: number): Round | undefined {
  const finished = rounds.filter((round) => round.participants > 0 && currentStep(round, now) === 'collect');
  return finished.find(({ id }) => ownExample(id)) ?? finished.sort((a, b) => b.id - a.id)[0];
}
