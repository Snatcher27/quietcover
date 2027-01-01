const DECLINED = 'You declined the request in your wallet.';
const PROBLEMS: Record<number, string> = {
  [-32002]: 'Your wallet already has a request waiting. Open it to answer.',
};

/** The error and everything it wraps, outermost first. */
function* causes(error: unknown) {
  for (let at = error; at; at = (at as { cause?: unknown }).cause) {
    const { code, name, message } = at as { code?: unknown; name?: unknown; message?: unknown };
    yield { code: typeof code === 'number' ? code : 0, name: String(name), message: String(message) };
  }
}

/** Whether the person said no, which is a choice and not an error. */
export const isRefusal = (error: unknown) =>
  [...causes(error)].some(({ code, message }) => code === 4001 || /user (rejected|denied)/i.test(message));

/** As guestSigner.ts says it. */
const TOO_DEAR = 'too high a gas price';
const TOO_LITTLE = /insufficient funds|exceeds the balance/i;

/** Whether nothing can have been sent. A wallet may also fail after it has sent a transaction. The guest wallet knows. */
export const isSurelyUnsent = (error: unknown) =>
  isRefusal(error) ||
  [...causes(error)].some(
    ({ code, name, message }) => code in PROBLEMS || name === 'NotSent' || TOO_LITTLE.test(message),
  );

const NO_ANSWER = /^(HttpRequestError|TimeoutError|RpcRateLimitError)$/;

/** What went wrong in the wallet, for the person using it, or `otherwise` if that is not known. */
export function walletProblem(error: unknown, otherwise = 'Your wallet reported an error.'): string {
  if (isRefusal(error)) return DECLINED;
  for (const { code, name, message } of causes(error)) {
    const known = PROBLEMS[code];
    if (known) return known;
    if (TOO_LITTLE.test(message)) {
      return 'This wallet does not have enough tBNB for the network fee.';
    }
    if (message.includes(TOO_DEAR)) {
      return 'The network’s fees are higher than a guest wallet pays. Wait until they are lower.';
    }
    if (NO_ANSWER.test(name)) return 'BNB testnet did not answer.';
  }
  return otherwise;
}

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
