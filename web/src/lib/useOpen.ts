// Opening sealed values. Part of Zama's SDK, so only pages inside `ZamaRoot` can use this.
import { useZamaSDK } from '@zama-fhe/react-sdk';
import { useState } from 'react';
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

  const here = useHere();

  const decrypt = async (values: readonly Sealed[]) => {
    const inputs = values.map(({ handle, contract }) => ({ encryptedValue: handle, contractAddress: contract }));
    for (let attempt = 1; ; attempt++) {
      try {
        return await sdk.decryption.decryptValues(inputs, { timeout: 60_000 });
      } catch (error) {
        if (attempt >= 5 || !mayBeEarly(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        if (!here.current) throw error;
      }
    }
  };

  const open = async (values: readonly Sealed[]) => {
    setProblem(null);
    try {
      if (!(await sdk.permits.hasPermit(CONTRACTS))) {
        setOpening('signing');
        await sdk.permits.grantPermit(CONTRACTS);
      }
      // The SDK would ask the next account for a signature that nobody requested.
      if (!here.current) return;
      setOpening('opening');
      const clear = await decrypt(values);
      setOpened((before) => ({ ...before, ...(clear as Record<Hex, bigint>) }));
    } catch (error) {
      const refused = isRefusal(error);
      const text = refused
        ? 'You said no in your wallet, so it stays sealed. You can open it whenever you like.'
        : walletProblem(error, 'Zama’s network did not open it. Wait a minute, then try again.');
      setProblem({ refused, text });
    } finally {
      setOpening(null);
    }
  };

  return { opened, opening, problem, open };
}
