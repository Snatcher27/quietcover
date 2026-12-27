const PROBLEMS: Record<number, string> = {
  4001: 'You declined the request in your wallet.',
  [-32002]: 'Your wallet already has a request waiting. Open it to answer.',
};

/** What went wrong in the wallet, for the person using it. Looks through wrapped errors. */
export function walletProblem(error: unknown): string {
  for (let at = error; at; at = (at as { cause?: unknown }).cause) {
    const known = PROBLEMS[(at as { code?: number }).code ?? 0];
    if (known) return known;
  }
  return 'Your wallet could not do that.';
}

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
