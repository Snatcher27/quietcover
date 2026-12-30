// Whether the private balance is known to be enough. It is sealed, also to this page, but the reference to it changes
// with every payment. So while it is still the one from right after the demo's test money arrived, all of that money
// is there. Only public data is kept: that reference, and the hash of the transaction.
import { useEffect, useState } from 'react';
import type { Address, Hex } from 'viem';

import type { Kind, Transactions } from './transactions';

interface Money {
  hash: Hex;
  balance: Hex;
}

/** For browsers that refuse to store anything. */
const memory = new Map<string, Money>();
const keyOf = (account: Address) => `quietcover:money:${account.toLowerCase()}`;

function read(account: Address): Money | null {
  const key = keyOf(account);
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Money> | null;
    if (typeof value?.hash === 'string' && typeof value.balance === 'string') return value as Money;
  } catch {
    // Not readable: what this visit remembers is left.
  }
  return memory.get(key) ?? null;
}

/**
 * `balance` is the reference as new as the last transaction, or `undefined` while there is none. `kinds` are the
 * transactions that bring enough test money for every choice, once they succeed.
 */
export function useKnownMoney(
  account: Address,
  { ended }: Pick<Transactions, 'ended'>,
  balance: Hex | null | undefined,
  kinds: readonly Kind[],
): boolean {
  const [known, setKnown] = useState(() => read(account));
  // Noted once for each transaction: what the balance is later on may be less.
  if (balance && ended?.how === 'success' && kinds.includes(ended.kind) && ended.hash !== known?.hash) {
    setKnown({ hash: ended.hash, balance });
  }
  useEffect(() => {
    if (!known) return;
    memory.set(keyOf(account), known);
    try {
      localStorage.setItem(keyOf(account), JSON.stringify(known));
    } catch {
      // The memory above serves until the page is reloaded.
    }
  }, [account, known]);
  return balance !== undefined && balance !== null && balance === known?.balance;
}
