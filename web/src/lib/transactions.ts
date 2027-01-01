// Sending a transaction and following it until it is mined, also after a reload, so that nobody is
// asked to send the same thing twice. Only the kind of transaction and its hash are kept in the
// browser: both are public. A side or an amount is never kept.
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { Address, Hex, PublicClient } from 'viem';
import {
  getBlock,
  getBlockNumber,
  getTransaction,
  getTransactionCount,
  getTransactionReceipt,
  readContract,
} from 'viem/actions';
import { useConfig, usePublicClient } from 'wagmi';
import { getConnection, writeContract, type WriteContractParameters } from 'wagmi/actions';

import { publicDemoFeedAbi, quietCoverAbi } from './abi';
import { ADDRESSES, CHAIN, GAS } from './config';
import { useAfterReceipt, WALLET_KEY } from './contract';
import { isDone, PUBLIC_KINDS } from './nextStep';
import { Phase } from './roundStatus';
import { isRefusal, isSurelyUnsent, walletProblem } from './wallet';

export type Kind = keyof typeof GAS;

/** The kinds that call `DemoHelper.advance`. They differ in how much gas they may use. */
export const ADVANCE_KINDS = ['start', 'check', 'payout'] as const satisfies readonly Kind[];
export type AdvanceKind = (typeof ADVANCE_KINDS)[number];
const isAdvance = (kind: Kind) => ADVANCE_KINDS.some((one) => one === kind);

export interface Pending {
  kind: Kind;
  /** The round it is about, if any. */
  round?: number;
  hash: Hex;
  /** By this device's clock, in milliseconds. */
  sentAt: number;
  /** Its number among the wallet's transactions, once the network has it. */
  nonce?: number;
  /** Since when, by this device's clock, no node has shown it. Unset while one does. */
  missingSince?: number;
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
  | ({ state: 'waiting' } & Pick<Pending, 'nonce' | 'missingSince'>)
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
  { hash, nonce: noted, sentAt, missingSince }: Pending,
  now: number,
): Promise<Progress> {
  const end = async (): Promise<Progress | null> => {
    const receipt = await getTransactionReceipt(client, { hash }).catch(orNull('TransactionReceiptNotFoundError'));
    return receipt && { state: 'mined', status: receipt.status, blockNumber: receipt.blockNumber };
  };
  const ended = await end();
  if (ended) return ended;

  const transaction = await getTransaction(client, { hash }).catch(orNull('TransactionNotFoundError'));
  // If it is mined without a receipt yet, the next look will find that.
  if (transaction) return { state: 'waiting', nonce: transaction.nonce };

  // One missing answer may come from a node that is behind, so it takes two in a row to believe it.
  if (noted !== undefined && missingSince !== undefined) {
    const mined = await getTransactionCount(client, { address: account });
    // Its number is used up, and not by itself. Everything read from here on is as new as that.
    if (mined > noted) return (await end()) ?? { state: 'replaced', blockNumber: await getBlockNumber(client) };
  }
  const since = missingSince ?? (noted === undefined ? sentAt : now);
  return now - since >= UNKNOWN_AFTER ? { state: 'unknown' } : { state: 'waiting', nonce: noted, missingSince: since };
}

/**
 * Whether something anyone may do that was refused had been done by another transaction by the end of that block. Asked once,
 * when it ends: what someone does later is not why this one failed. If it cannot be read, nobody is named.
 */
async function wasOvertaken(client: PublicClient, { kind, round }: Pending, blockNumber: bigint): Promise<boolean> {
  const step = PUBLIC_KINDS.find((one) => one === kind);
  try {
    if ((!step && !isAdvance(kind) && kind !== 'drop') || round === undefined) return false;
    const [{ sources }, phase, , , lastReading, triggered] = await readContract(client, {
      address: ADDRESSES.quietCover,
      abi: quietCoverAbi,
      functionName: 'getRound',
      args: [BigInt(round)],
      blockNumber,
    });
    const [address] = sources;
    if (kind === 'drop' && address) {
      const [{ timestamp }, droppedUntil] = await Promise.all([
        getBlock(client, { blockNumber }),
        readContract(client, { address, abi: publicDemoFeedAbi, functionName: 'droppedUntil', blockNumber }),
      ]);
      return timestamp < droppedUntil;
    }
    // The helper has nothing to do only in a round that is over already.
    if (!step) return phase === Phase.Settled || phase === Phase.Cancelled;
    return isDone(step, { phase: phase as Phase, lastReading, triggered });
  } catch {
    return false;
  }
}

/** What one wallet is doing, shared by every part of the page. */
interface Activity {
  /** The wallet is asking its owner to confirm this. */
  asking: Kind | null;
  /** What `asking`, `pending`, `ended` or `failed` is about, whichever is set. */
  subject: { kind: Kind; round?: number } | null;
  pending: Pending | null;
  /** How the last transaction ended. */
  ended: {
    kind: Kind;
    hash: Hex;
    how: 'success' | 'reverted' | 'replaced';
    /** It was refused, and by then another transaction had done what it was for. */
    overtaken: boolean;
  } | null;
  /**
   * What went wrong when the wallet was last asked. Saying no is a choice, not an error. Unless it is
   * `certain`, the wallet may have sent the transaction all the same. `mined` is how many of the wallet's
   * transactions were on the chain before it was asked, if known: once there are more, the doubt is over.
   */
  failed: { refused: boolean; certain: boolean; text: string; mined?: number } | null;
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

const read = (key: string) => parsePending(stored(() => localStorage.getItem(key)));

function activityOf(account: Address): Activity {
  const key = storageKey(account);
  let activity = activities.get(key);
  if (!activity) {
    const pending = read(key);
    activity = { asking: null, subject: pending, pending, ended: null, failed: null };
    activities.set(key, activity);
  }
  return activity;
}

function change(account: Address, part: Partial<Activity>) {
  const key = storageKey(account);
  const before = activityOf(account);
  const next = { ...before, ...part };
  activities.set(key, next);
  // Another tab may have noted a transaction of its own since. Only a new one of this tab's replaces that.
  const isOwn = before.pending !== null && read(key)?.hash === before.pending.hash;
  stored(() => {
    if (next.pending) {
      if (isOwn || next.pending.hash !== before.pending?.hash) localStorage.setItem(key, JSON.stringify(next.pending));
    } else if (isOwn) localStorage.removeItem(key);
  });
  listeners.forEach((listener) => {
    listener();
  });
}

/** Takes over what another tab has just sent. How it ends, each tab finds out by itself. */
function adopt(account: Address) {
  const { asking, pending } = activityOf(account);
  const others = asking || pending ? null : read(storageKey(account));
  if (others) change(account, { subject: others, pending: others, ended: null, failed: null });
}

const subscribeTo = (account: Address) => (listener: () => void) => {
  const onStorage = () => {
    adopt(account);
  };
  listeners.add(listener);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
};

export type Call = Pick<WriteContractParameters, 'address' | 'abi' | 'functionName' | 'args'>;

export type Transactions = ReturnType<typeof useTransactions>;

/** Whether the last transaction was a join of that round that the contract refused. */
export const isRefusedJoin = ({ subject, ended }: Pick<Transactions, 'subject' | 'ended'>, round: number) =>
  ended?.how === 'reverted' && subject?.kind === 'join' && subject.round === round;

/** Whether the last transaction is one of `kinds`, about `round`. */
export const isAbout = ({ subject }: Transactions, kinds: readonly Kind[], round?: number) =>
  subject !== null && kinds.includes(subject.kind) && subject.round === round;

/** Sends for `account`, one transaction at a time, and tells how it is going. `send` never throws. */
export function useTransactions(account: Address) {
  const config = useConfig();
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const queryClient = useQueryClient();
  const afterReceipt = useAfterReceipt();
  const subscribe = useMemo(() => subscribeTo(account), [account]);
  const activity = useSyncExternalStore(subscribe, () => activityOf(account));
  const { pending, failed } = activity;

  const follow = async (sent: Pending) => {
    const progress = await followUp(client, account, sent, Date.now());
    if (activityOf(account).pending?.hash !== sent.hash) return progress;
    if (progress.state === 'mined' || progress.state === 'replaced') {
      // The new state is read first, so that the step just done is never offered again.
      await afterReceipt(progress);
      const how = progress.state === 'mined' ? progress.status : 'replaced';
      const overtaken = how === 'reverted' && (await wasOvertaken(client, sent, progress.blockNumber));
      if (activityOf(account).pending?.hash !== sent.hash) return progress;
      change(account, { pending: null, ended: { kind: sent.kind, hash: sent.hash, how, overtaken } });
    } else if (progress.state === 'waiting') {
      const { nonce, missingSince } = progress;
      if (nonce !== sent.nonce || missingSince !== sent.missingSince) {
        change(account, { pending: { ...sent, nonce, missingSince } });
      }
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

  const doubt = failed && !failed.certain && failed.mined !== undefined ? { ...failed, mined: failed.mined } : null;
  useQuery({
    queryKey: ['doubt', account, doubt?.mined],
    refetchInterval: 3_000,
    retry: false,
    queryFn:
      doubt === null
        ? skipToken
        : async () => {
            const mined = await getTransactionCount(client, { address: account });
            if (mined > doubt.mined) {
              // The page shows what it did before the notice goes.
              await afterReceipt({ blockNumber: await getBlockNumber(client) });
              change(account, { failed: null });
            }
            return mined;
          },
  });

  const send = useCallback(
    async (kind: Kind, call: Call, round?: number) => {
      adopt(account);
      const { asking, pending } = activityOf(account);
      // The wallet may have switched to another account while something was being prepared for this one.
      if (asking || pending || getConnection(config).address !== account) return;
      change(account, { asking: kind, subject: { kind, round }, ended: null, failed: null });
      const mined = getTransactionCount(client, { address: account }).catch(() => undefined);
      try {
        // The price that the page has worked out the fees with. Left to the wallet, it could be another.
        const known = queryClient.getQueriesData<{ gasPrice?: bigint }>({ queryKey: [...WALLET_KEY, account] });
        const gasPrice = known.findLast(([, state]) => state?.gasPrice !== undefined)?.[1]?.gasPrice;
        const fees = gasPrice === undefined ? {} : { gasPrice };
        const hash = await writeContract(config, { ...call, ...fees, account, chainId: CHAIN.id, gas: GAS[kind] });
        change(account, { asking: null, pending: { kind, round, hash, sentAt: Date.now() } });
      } catch (error) {
        const failed = {
          refused: isRefusal(error),
          certain: isSurelyUnsent(error),
          text: walletProblem(error),
          mined: await mined,
        };
        change(account, { asking: null, failed });
        // If it was sent after all, the wallet's state shows it as busy.
        if (!failed.certain) void queryClient.invalidateQueries({ queryKey: WALLET_KEY });
      }
    },
    [account, client, config, queryClient],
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
