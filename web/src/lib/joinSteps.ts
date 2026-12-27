export type JoinStep = 'connect' | 'switch' | 'fund' | 'approve' | 'join' | 'done';

/** What the chain and the wallet say, and nothing the site remembers, so a reload changes nothing. */
export interface JoinState {
  connected: boolean;
  chainOk: boolean;
  /**
   * The token holds a private balance for this wallet. It says nothing about how much: only the owner
   * can open that, and joining does not require it. A wallet without one has certainly nothing to pay with.
   */
  balanceKnown: boolean;
  /** QuietCover may collect the payment, and will still be allowed to in a few minutes. */
  hasOperator: boolean;
  joined: boolean;
}

/** The one thing to do next. */
export function joinStep({ connected, chainOk, balanceKnown, hasOperator, joined }: JoinState): JoinStep {
  if (!connected) return 'connect';
  if (!chainOk) return 'switch';
  if (joined) return 'done';
  if (!balanceKnown) return 'fund';
  return hasOperator ? 'join' : 'approve';
}
