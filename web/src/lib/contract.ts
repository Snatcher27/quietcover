// Reading the contract. Each `readAtOrAfter` is answered from one block. The rounds take one such read
// and their prices the next, which is at least as new. Nothing shown is replaced by something older.
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import {
  parseAbi,
  type Address,
  type ContractFunctionParameters,
  type MulticallReturnType,
  type PublicClient,
  type TransactionReceipt,
} from 'viem';
import { multicall } from 'viem/actions';
import { usePublicClient } from 'wagmi';

import { priceSourceAbi, publicDemoFeedAbi, quietCoverAbi } from './abi';
import { ADDRESSES, CHAIN, DEMO_PAIRS } from './config';
import type { Phase, PriceSource, Round } from './roundStatus';

const clockAbi = parseAbi([
  'function getBlockNumber() view returns (uint256)',
  'function getCurrentBlockTimestamp() view returns (uint256)',
]);
const clock = { address: CHAIN.contracts.multicall3.address, abi: clockAbi } as const;

export interface Read<T> {
  /** The block the values are from, and its time. */
  block: bigint;
  time: number;
  results: T;
}

/**
 * Makes all the calls in one request and returns their results with the block they are from. The
 * public nodes may serve old state right after a receipt, so while the answer is from before
 * `minBlock` this asks again, and then fails rather than return old values. With `at` the calls are
 * answered as if the block's time were that, which not every node can do.
 */
export async function readAtOrAfter<const T extends readonly ContractFunctionParameters[]>(
  client: PublicClient,
  contracts: T,
  minBlock: bigint,
  { attempts = 12, wait = 750, at }: { attempts?: number; wait?: number; at?: number } = {},
): Promise<Read<MulticallReturnType<T>>> {
  for (let attempt = 1; ; attempt++) {
    const answers = await multicall(client, {
      contracts: [
        { ...clock, functionName: 'getBlockNumber' },
        { ...clock, functionName: 'getCurrentBlockTimestamp' },
        ...contracts,
      ] as readonly ContractFunctionParameters[],
      // One request whatever its size: separate ones could be answered from different blocks.
      batchSize: 0,
      blockOverrides: at === undefined ? undefined : { time: BigInt(at) },
    });
    const [block, time, ...results] = answers;
    // With no answer at all, each result holds the request's own error.
    if (block?.status !== 'success' || time?.status !== 'success') throw block?.error ?? new Error('No answer');
    if ((block.result as bigint) >= minBlock) {
      return {
        block: block.result as bigint,
        time: Number(time.result),
        results: results as unknown as MulticallReturnType<T>,
      };
    }
    if (attempt >= attempts) throw new Error(`BNB testnet has not caught up to block ${String(minBlock)} yet`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

const quietCover = { address: ADDRESSES.quietCover, abi: quietCoverAbi } as const;

/** Whether it is a demo price that anyone can lower. */
const isLowered = (address: Address) => DEMO_PAIRS.some(({ feed }) => feed === address);

export async function fetchRounds(client: PublicClient, minBlock: bigint): Promise<Omit<Snapshot, 'offset'>> {
  const counted = await readAtOrAfter(client, [{ ...quietCover, functionName: 'roundCount' }], minBlock);
  const [count] = counted.results;
  if (count.status !== 'success') throw count.error;
  const ids = Array.from({ length: Number(count.result) }, (_, id) => id);

  const found = await readAtOrAfter(
    client,
    ids.map((id) => ({ ...quietCover, functionName: 'getRound', args: [BigInt(id)] }) as const),
    counted.block,
  );
  const raw = found.results.flatMap((answer, id) =>
    answer.status === 'success' ? [{ id, values: answer.result }] : [],
  );
  const unread = ids.filter((id) => found.results[id]?.status !== 'success');

  const addresses = [...new Set(raw.flatMap(({ values: [terms] }) => terms.sources))];
  const asked = addresses.flatMap((address) => [
    { address, abi: priceSourceAbi, functionName: 'read' } as const,
    { address, abi: priceSourceAbi, functionName: 'isDemo' } as const,
    // Only these sources have it, so the others are not asked.
    ...(isLowered(address) ? [{ address, abi: publicDemoFeedAbi, functionName: 'droppedUntil' } as const] : []),
  ]);
  const prices = await readAtOrAfter(client, asked, found.block);
  const source = (address: (typeof addresses)[number], maxAge: number): PriceSource => {
    const isKnownDemo = address === ADDRESSES.demoFeed || isLowered(address);
    const own = asked.flatMap((call, i) => (call.address === address ? [prices.results[i]] : []));
    const [read, demo, dropped] = own;
    const [price8, updatedAt] = read?.status === 'success' ? (read.result as readonly [bigint, bigint]) : [null, null];
    return {
      address,
      maxAge,
      demo: demo?.status === 'success' ? (demo.result as boolean) : isKnownDemo || null,
      price8,
      updatedAt: updatedAt === null ? null : Number(updatedAt),
      readAt: prices.time,
      ...(dropped?.status === 'success' && { droppedUntil: Number(dropped.result) }),
    };
  };

  const rounds = raw.map(({ id, values }): Round => {
    const [terms, phase, participants, lowSince, lastReading, triggered] = values;
    const { sources, maxAges, ...rest } = terms;
    return {
      ...rest,
      id,
      readAt: found.time,
      phase: phase as Phase,
      participants,
      lowSince,
      lastReading,
      triggered,
      sources: sources.map((address, i) => source(address, maxAges[i] ?? 0)),
    };
  });
  return { block: found.block, time: prices.time, rounds, unread };
}

export interface Snapshot {
  block: bigint;
  time: number;
  /** Seconds to add to this device's clock to get the chain's time. */
  offset: number;
  rounds: Round[];
  /** The ids of rounds that could not be read. */
  unread: number[];
}

export const keepNewer = (shown: Snapshot | undefined, fetched: Snapshot) =>
  shown && shown.block > fetched.block ? shown : fetched;

/** The offset to use from now on. It moves only for a real change, so that countdowns do not jump. */
export function chainOffset(chainTime: number, deviceMs: number, current: number | undefined): number {
  const offset = chainTime - Math.floor(deviceMs / 1000);
  return current !== undefined && Math.abs(offset - current) <= 5 ? current : offset;
}

/** How long parts of a page that open one after the other share one answer. A receipt asks again at once. */
export const SHARED = 5_000;

const ROUNDS_KEY = ['rounds'] as const;
/** The start of the key of every query about one wallet, so that a receipt refreshes them. */
export const WALLET_KEY = ['wallet'] as const;
/** The latest block that a receipt of the user's was in. Every read must be at least as new. */
let receiptBlock = 0n;

async function refreshRounds(client: PublicClient, queryClient: QueryClient): Promise<Snapshot> {
  const fetched = await fetchRounds(client, receiptBlock);
  const shown = queryClient.getQueryData<Snapshot>(ROUNDS_KEY);
  return keepNewer(shown, { ...fetched, offset: chainOffset(fetched.time, Date.now(), shown?.offset) });
}

/** Every round, refreshed every 15 seconds. Needs no wallet. */
export function useRounds() {
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const queryClient = useQueryClient();
  return useQuery(
    queryOptions({
      queryKey: ROUNDS_KEY,
      queryFn: () => refreshRounds(client, queryClient),
      // After a failed first load the page offers a retry, and must not flicker between the two.
      refetchInterval: ({ state }) => (state.data ? 15_000 : false),
      staleTime: SHARED,
      // The transport already tries both nodes.
      retry: false,
    }),
  );
}

/** One round. `round` is undefined while loading, if it cannot be read, and if no round has this id. */
export function useRound(id: number) {
  const query = useRounds();
  return { ...query, round: query.data?.rounds.find((round) => round.id === id) };
}

/**
 * Call the function returned with every receipt of the user's. It makes all later reads at least as
 * new as that receipt, and refreshes the rounds and the wallet. Pass `minBlock()` to your own `readAtOrAfter`.
 */
export function useAfterReceipt() {
  const queryClient = useQueryClient();
  return useCallback(
    async ({ blockNumber }: Pick<TransactionReceipt, 'blockNumber'>) => {
      if (blockNumber > receiptBlock) receiptBlock = blockNumber;
      await Promise.all(
        [ROUNDS_KEY, WALLET_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey: [...queryKey] })),
      );
    },
    [queryClient],
  );
}

/** The chain's time now, in seconds, for a decision just before sending something. */
export const chainNow = ({ time, offset }: Snapshot) => Math.max(time, Math.floor(Date.now() / 1000) + offset);

export const minBlock = () => receiptBlock;

const everySecond = (tick: () => void) => {
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
  };
};

/** The chain's time now, in seconds, given a snapshot's `offset`. Updates every second. */
export function useChainNow(offset: number): number {
  return useSyncExternalStore(everySecond, () => Math.floor(Date.now() / 1000)) + offset;
}
