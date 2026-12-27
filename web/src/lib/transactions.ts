// Sending a transaction and following it until it is mined, also after a reload, so that nobody is
// asked to send the same thing twice. Only the kind of transaction and its hash are kept in the
// browser: both are public. A side or an amount is never kept.
import { skipToken, useQuery } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import type { Address, Hex, PublicClient } from 'viem';
import { getBlockNumber, getTransaction, getTransactionCount, getTransactionReceipt } from 'viem/actions';
import { useConfig, usePublicClient } from 'wagmi';
import { getConnection, writeContract, type WriteContractParameters } from 'wagmi/actions';

import { CHAIN, GAS } from './config';
import { useAfterReceipt } from './contract';
import { isRefusal, walletProblem } from './wallet';

export type Kind = keyof typeof GAS;

export interface Pending {
  kind: Kind;
  hash: Hex;
  /** By this device's clock, in milliseconds. */
  sentAt: number;
  /** Its number among the wallet's transactions, once the network has it. */
  nonce?: number;
}

/** How long, in milliseconds, before someone may stop waiting for a transaction nobody knows. */
export const UNKNOWN_AFTER = 60_000;

export function parsePending(text: string | null): Pending | null {
  try {
    const value = JSON.parse(text ?? 'null') as Partial<Pending> | null;
    const known = value?.kind !== undefined && Object.hasOwn(GAS, value.kind);
    const valid = known && /^0x[0-9a-f]{64}$/i.test(value.hash ?? '') && typeof value.sentAt === 'number';
    return valid ? (value as Pending) : null;
  } catch {
    return null;
  }
}

export type Progress =
  | { state: 'waiting'; nonce: number | undefined }
  | { state: 'mined'; status: 'success' | 'reverted'; blockNumber: bigint }
  /** Another transaction took its place. What that did is on the chain by `blockNumber`. */
  | { state: 'replaced'; blockNumber: bigint }
  /** No node has heard of it for a while. */
  | { state: 'unknown' };

/** `null` for the error a node gives when it does not have something. */
const orNull = (name: string) => (error: unknown) => {
  if ((error as Error).name === name) return null;
  throw error;
};

export async function followUp(
  client: PublicClient,
  account: Address,
  { hash, nonce: noted, sentAt }: Pending,
  now: number,
): Promise<Progress> {
  const receipt = await getTransactionReceipt(client, { hash }).catch(orNull('TransactionReceiptNotFoundError'));
  if (receipt) return { state: 'mined', status: receipt.status, blockNumber: receipt.blockNumber };

  const transaction = await getTransaction(client, { hash }).catch(orNull('TransactionNotFoundError'));
  // A mined one without a receipt yet: the next look will find it.
  if (transaction?.blockNumber) return { state: 'waiting', nonce: transaction.nonce };
  const nonce = transaction?.nonce ?? noted;
  if (nonce !== undefined) {
    const mined = await getTransactionCount(client, { address: account });
    // Its number is used up and no node shows it. Everything read from here on is as new as that.
    if (mined > nonce && !transaction) return { state: 'replaced', blockNumber: await getBlockNumber(client) };
    return { state: 'waiting', nonce };
  }
  return now - sentAt >= UNKNOWN_AFTER ? { state: 'unknown' } : { state: 'waiting', nonce };
}

/** What one wallet is doing, shared by every part of the page. */
interface Activity {
  /** The wallet is asking its owner to confirm this. */
  asking: Kind | null;
  pending: Pending | null;
  /** How the last transaction ended. */
  ended: { kind: Kind; how: 'success' | 'reverted' | 'replaced' } | null;
  /** Why the last one was not sent. Saying no is a choice, not an error. */
  unsent: { refused: boolean; text: string } | null;
}

const activities = new Map<string, Activity>();
const listeners = new Set<() => void>();
const storageKey = (account: Address) => `quietcover:pending:${account.toLowerCase()}`;

/** Some browsers refuse to store anything. Then a reload relies on what the wallet's node says is waiting. */
function stored<T>(access: () => T): T | null {
  try {
    return access();
  } catch {
    return null;
  }
}

function activityOf(account: Address): Activity {
  const key = storageKey(account);
  let activity = activities.get(key);
  if (!activity) {
    activity = {
      asking: null,
      pending: parsePending(stored(() => localStorage.getItem(key))),
      ended: null,
      unsent: null,
    };
    activities.set(key, activity);
  }
  return activity;
}

function change(account: Address, part: Partial<Activity>) {
  const key = storageKey(account);
  const next = { ...activityOf(account), ...part };
  activities.set(key, next);
  stored(() => {
    if (next.pending) localStorage.setItem(key, JSON.stringify(next.pending));
    else localStorage.removeItem(key);
  });
  listeners.forEach((listener) => {
    listener();
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export type Call = Pick<WriteContractParameters, 'address' | 'abi' | 'functionName' | 'args'>;

export type Transactions = ReturnType<typeof useTransactions>;

/** Sends for `account`, one transaction at a time, and tells how it is going. `send` never throws. */
export function useTransactions(account: Address) {
  const config = useConfig();
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const afterReceipt = useAfterReceipt();
  const activity = useSyncExternalStore(subscribe, () => activityOf(account));
  const { pending } = activity;

  const follow = async (sent: Pending) => {
    const progress = await followUp(client, account, sent, Date.now());
    if (activityOf(account).pending?.hash !== sent.hash) return progress;
    if (progress.state === 'mined' || progress.state === 'replaced') {
      // The new state is read first, so that the step just done is never offered again.
      await afterReceipt(progress);
      const how = progress.state === 'mined' ? progress.status : 'replaced';
      change(account, { pending: null, ended: { kind: sent.kind, how } });
    } else if (progress.state === 'waiting' && progress.nonce !== sent.nonce) {
      change(account, { pending: { ...sent, nonce: progress.nonce } });
    }
    return progress;
  };
  const { data } = useQuery({
    queryKey: ['transaction', account, pending?.hash],
    refetchInterval: 1_500,
    refetchIntervalInBackground: true,
    retry: false,
    queryFn: pending === null ? skipToken : () => follow(pending),
  });

  const send = useCallback(
    async (kind: Kind, call: Call) => {
      const { asking, pending } = activityOf(account);
      // The wallet may have switched to another account while something was being prepared for this one.
      if (asking || pending || getConnection(config).address !== account) return;
      change(account, { asking: kind, ended: null, unsent: null });
      try {
        const hash = await writeContract(config, { ...call, account, chainId: CHAIN.id, gas: GAS[kind] });
        change(account, { asking: null, pending: { kind, hash, sentAt: Date.now() } });
      } catch (error) {
        change(account, { asking: null, unsent: { refused: isRefusal(error), text: walletProblem(error) } });
      }
    },
    [account, config],
  );

  return {
    ...activity,
    send,
    /** Set once no node has heard of the transaction for a while. Forgets it. */
    stopWaiting:
      pending && data?.state === 'unknown'
        ? () => {
            change(account, { pending: null });
          }
        : undefined,
  };
}
