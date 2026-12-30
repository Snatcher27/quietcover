import { useState } from 'react';

import { ADDRESSES } from '../lib/config';
import { formatAmount } from '../lib/format';
import { tokenAbi } from '../lib/tokenAbi';
import type { Call, Kind, Transactions } from '../lib/transactions';
import type { WalletState } from '../lib/walletState';
import { Button } from './ui';

const UNIT = 1_000_000n;
const SIZES = [100n * UNIT, 1_000n * UNIT, 10_000n * UNIT] as const;
/** The largest gives the least away about what it is for. */
const DEFAULT_SIZE = SIZES[2];

/** The three transactions, in order. */
export const MONEY_STEPS = ['mint', 'approve', 'wrap'] as const satisfies readonly Kind[];

/**
 * Free test USDC, made private. What is done and what comes next is read from the wallet's own state,
 * so this carries on after a reload or a refusal.
 */
export function GetTestMoney({
  wallet,
  tx,
  largest = false,
}: {
  wallet: WalletState;
  tx: Transactions;
  /** The largest size, without a choice. */
  largest?: boolean;
}) {
  const { account, ordinary, allowance } = wallet;
  const [size, setSize] = useState<bigint>(
    () => (largest ? undefined : SIZES.findLast((one) => ordinary >= one)) ?? DEFAULT_SIZE,
  );
  const next = ordinary < size ? 'mint' : allowance < size ? 'approve' : 'wrap';
  const amount = formatAmount(size);
  const working = tx.asking !== null || tx.pending !== null;

  const steps: Record<(typeof MONEY_STEPS)[number], { title: string; button: string; call: Call }> = {
    mint: {
      title: `Get ${amount} ordinary test USDC, for free`,
      button: `Get ${amount} test USDC`,
      call: { address: ADDRESSES.underlying, abi: tokenAbi, functionName: 'mint', args: [account, size] },
    },
    approve: {
      title: `Allow the private token to take ${amount} of it`,
      button: `Allow ${amount}`,
      call: { address: ADDRESSES.underlying, abi: tokenAbi, functionName: 'approve', args: [ADDRESSES.token, size] },
    },
    wrap: {
      title: `Swap it for ${amount} private test USDC`,
      button: `Make ${amount} private`,
      call: { address: ADDRESSES.token, abi: tokenAbi, functionName: 'wrap', args: [account, size] },
    },
  };

  return (
    <div className="money">
      {!largest && (
        <>
          <fieldset className="sizes" disabled={working}>
            <legend>How much test money?</legend>
            {SIZES.map((one) => (
              <label key={one}>
                <input
                  type="radio"
                  name="size"
                  checked={one === size}
                  onChange={() => {
                    setSize(one);
                  }}
                />
                <span>{formatAmount(one)}</span>
              </label>
            ))}
          </fieldset>
          <p className="fine">
            These amounts are public. The amount you join with is not. Take more than you need: it gives less away.
          </p>
        </>
      )}
      <ol className="todo">
        {MONEY_STEPS.map((kind, i) => {
          const done = i < MONEY_STEPS.indexOf(next);
          return (
            <li
              key={kind}
              className={done ? 'todo__done' : undefined}
              aria-current={kind === next ? 'step' : undefined}
            >
              {steps[kind].title}
              {done && <span className="hidden">, done</span>}
            </li>
          );
        })}
      </ol>
      <Button busy={working} onClick={() => void tx.send(next, steps[next].call)}>
        {steps[next].button}
      </Button>
    </div>
  );
}
