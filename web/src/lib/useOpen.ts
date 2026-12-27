// Opening sealed values. Part of Zama's SDK, so only pages inside `ZamaRoot` can use this.
import { useZamaSDK } from '@zama-fhe/react-sdk';
import { useEffect, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';

import { ADDRESSES } from './config';
import { useHere } from './useHere';
import { isRefusal, walletProblem } from './wallet';

/** One signature opens both: the private balance, and everything a round holds for its owner. */
const CONTRACTS = [ADDRESSES.token, ADDRESSES.quietCover];

const NOT_ALLOWED_YET = /not (authorized|allowed|entitled)/i;

/** The SDK's own node may still be behind the receipt that allowed the owner to open a value. */
const mayBeEarly = (error: unknown) => NOT_ALLOWED_YET.test((error as Error).message);

export interface Sealed {
  handle: Hex;
  contract: Address;
}

export type Opening = 'signing' | 'opening' | null;

/**
 * Opens the connected wallet's values, only when asked. They live in the component that uses this, so
 * give it `key={account}`: another account then never sees them, not even for a moment. Values are found by
 * handle, and a changed balance has a new one, so an old amount is never taken for the current one.
 */
export function useOpen() {
  const sdk = useZamaSDK();
  const [opened, setOpened] = useState<Partial<Record<Hex, bigint>>>({});
  const [opening, setOpening] = useState<Opening>(null);
  const [problem, setProblem] = useState<{ refused: boolean; text: string } | null>(null);
  /** Counts the times something was asked for, so that a wait can be timed from its own start. */
  const [attempt, setAttempt] = useState(0);
  const running = useRef<{ stop: AbortController; values: readonly Sealed[] } | null>(null);

  const here = useHere();
  useEffect(() => () => running.current?.stop.abort(), []);

  const decrypt = async (values: readonly Sealed[], signal: AbortSignal, isOver: () => boolean) => {
    const inputs = values.map(({ handle, contract }) => ({ encryptedValue: handle, contractAddress: contract }));
    for (let attempt = 1; ; attempt++) {
      try {
        return await sdk.decryption.decryptValues(inputs, { timeout: 60_000, signal });
      } catch (error) {
        if (attempt >= 5 || isOver() || !mayBeEarly(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        if (isOver()) throw error;
      }
    }
  };

  const open = async (values: readonly Sealed[]) => {
    running.current?.stop.abort();
    const stop = new AbortController();
    running.current = { stop, values };
    const isOver = () => stop.signal.aborted || !here.current;
    setProblem(null);
    setAttempt((count) => count + 1);
    try {
      if (!(await sdk.permits.hasPermit(CONTRACTS))) {
        setOpening('signing');
        await sdk.permits.grantPermit(CONTRACTS);
      }
      // The SDK would ask the next account for a signature that nobody requested.
      if (isOver()) return;
      setOpening('opening');
      const clear = await decrypt(values, stop.signal, isOver);
      if (isOver()) return;
      setOpened((before) => ({ ...before, ...(clear as Record<Hex, bigint>) }));
    } catch (error) {
      if (isOver()) return;
      const refused = isRefusal(error);
      const text = refused
        ? 'You said no in your wallet, so it stays sealed. You can open it whenever you like.'
        : walletProblem(error, 'Zama’s network did not open it. Wait a minute, then try again.');
      setProblem({ refused, text });
    } finally {
      if (!isOver()) setOpening(null);
    }
  };

  /** Asks again for the same values, and forgets the attempt under way. */
  const retry = () => open(running.current?.values ?? []);

  return { opened, opening, problem, attempt, open, retry };
}

export type Opener = ReturnType<typeof useOpen>;
