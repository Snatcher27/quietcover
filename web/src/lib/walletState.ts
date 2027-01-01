// What the chain says about one wallet and one round: all that decides the next step of joining.
import { useQuery } from '@tanstack/react-query';
import {
  parseAbi,
  zeroHash,
  type Address,
  type ContractFunctionParameters,
  type Hex,
  type MulticallReturnType,
  type PublicClient,
} from 'viem';
import { getGasPrice, getTransactionCount } from 'viem/actions';
import { usePublicClient } from 'wagmi';

import { priceSourceAbi, quietCoverAbi } from './abi';
import { ADDRESSES, CHAIN, GAS, GAS_PRICE } from './config';
import { minBlock, readAtOrAfter, WALLET_KEY } from './contract';
import { Phase, sourceHealth, type PriceSource } from './roundStatus';
import { tokenAbi } from './tokenAbi';
import type { Kind } from './transactions';

/** A permission must hold for this long after now, in seconds, so that it does not end while someone is joining. */
export const OPERATOR_MARGIN = 300;

export interface WalletState {
  account: Address;
  block: bigint;
  /** For network fees, in wei. */
  tbnb: bigint;
  /** In wei for each unit of gas. */
  gasPrice: bigint;
  /** Ordinary test USDC, which anyone can see. */
  ordinary: bigint;
  /** How much of it the private token may take. */
  allowance: bigint;
  /** The sealed private balance, or `null` if this wallet never had one. */
  balance: Hex | null;
  /** Whether QuietCover may collect a payment, for at least `OPERATOR_MARGIN` more. */
  hasOperator: boolean;
  joined: boolean;
  /** This wallet's sealed position in the round, all unset until it has joined. */
  position: { paid: Hex; cover: Hex; deposit: Hex };
  /** A transaction of this wallet is waiting to be mined, perhaps sent before the page was reloaded. */
  busy: boolean;
}

const chainAbi = parseAbi(['function getEthBalance(address) view returns (uint256)']);
const token = { address: ADDRESSES.token, abi: tokenAbi } as const;
const underlying = { address: ADDRESSES.underlying, abi: tokenAbi } as const;
const quietCover = { address: ADDRESSES.quietCover, abi: quietCoverAbi } as const;

const isOperator = (account: Address) =>
  ({ ...token, functionName: 'isOperator', args: [account, ADDRESSES.quietCover] }) as const;
const getPosition = (account: Address, id: number) =>
  ({ ...quietCover, functionName: 'getPosition', args: [BigInt(id), account] }) as const;

/** Every result, or the first error. */
async function readAll<const T extends readonly ContractFunctionParameters[]>(
  ...args: Parameters<typeof readAtOrAfter<T>>
) {
  const { results, ...rest } = await readAtOrAfter<T>(...args);
  const values = (results as readonly { status: string; result?: unknown; error?: Error }[]).map((answer) => {
    if (answer.status !== 'success') throw answer.error ?? new Error('No answer');
    return answer.result;
  });
  return { ...rest, values: values as MulticallReturnType<T, false> };
}

/** Whether a transaction is waiting. Two nodes may disagree for a moment, and one may not answer. */
async function isBusy(client: PublicClient, address: Address): Promise<boolean> {
  const count = (blockTag: 'latest' | 'pending') => getTransactionCount(client, { address, blockTag });
  try {
    const [mined, all] = await Promise.all([count('latest'), count('pending')]);
    return all > mined;
  } catch {
    return false;
  }
}

export async function fetchWallet(
  client: PublicClient,
  account: Address,
  id: number,
  minBlock: bigint,
): Promise<WalletState> {
  const [now, busy, gasPrice] = await Promise.all([
    readAll(
      client,
      [
        {
          address: CHAIN.contracts.multicall3.address,
          abi: chainAbi,
          functionName: 'getEthBalance',
          args: [account],
        },
        { ...underlying, functionName: 'balanceOf', args: [account] },
        { ...underlying, functionName: 'allowance', args: [account, ADDRESSES.token] },
        { ...token, functionName: 'confidentialBalanceOf', args: [account] },
        isOperator(account),
        getPosition(account, id),
      ],
      minBlock,
    ),
    isBusy(client, account),
    // Only for telling whether there is enough tBNB, so not worth failing for.
    getGasPrice(client).catch(() => GAS_PRICE),
  ]);
  const [tbnb, ordinary, allowance, balance, operatorNow, [paid, cover, deposit, joined]] = now.values;
  // The token does not say when a permission ends, so ask whether it will still hold by then.
  const hasOperator =
    operatorNow &&
    (await readAll(client, [isOperator(account)], now.block, { at: now.time + OPERATOR_MARGIN }).then(
      ({ values }) => values[0],
      () => operatorNow,
    ));
  return {
    account,
    block: now.block,
    tbnb,
    gasPrice: gasPrice > GAS_PRICE ? gasPrice : GAS_PRICE,
    ordinary,
    allowance,
    balance: balance === zeroHash ? null : balance,
    hasOperator,
    joined,
    position: { paid, cover, deposit },
    busy,
  };
}

/**
 * The wallet's state, or `undefined` while there is none as new as the wallet's last transaction. While it has less tBNB
 * than `least`, it is read more often, as some is about to arrive.
 */
export function useWalletState(account: Address, id: number, least = 0n) {
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const query = useQuery({
    queryKey: [...WALLET_KEY, account, id],
    queryFn: () => fetchWallet(client, account, id, minBlock()),
    refetchInterval: ({ state: { data } }) => (data && data.tbnb < least ? 2_000 : data?.busy ? 3_000 : 15_000),
    retry: false,
  });
  const state = query.data && query.data.block >= minBlock() ? query.data : undefined;
  return { ...query, state };
}

/** The little that decides whether a join would go through, read just before the wallet is asked. */
export async function readBeforeJoin(
  client: PublicClient,
  account: Address,
  id: number,
  sources: readonly Address[],
  minBlock: bigint,
) {
  const calls = [
    { ...quietCover, functionName: 'getRound', args: [BigInt(id)] },
    getPosition(account, id),
    isOperator(account),
  ] as const;
  const reads = sources.map((address) => ({ address, abi: priceSourceAbi, functionName: 'read' }) as const);
  const { results, time, block } = await readAtOrAfter(client, [...calls, ...reads], minBlock);
  const [round, position, operator] = results as unknown as MulticallReturnType<typeof calls>;
  const prices = results.slice(calls.length);
  if (round.status !== 'success') throw round.error;
  if (position.status !== 'success') throw position.error;
  if (operator.status !== 'success') throw operator.error;
  const [terms, phase, participants] = round.result;
  return {
    block,
    time,
    phase,
    participants,
    joined: position.result[3],
    mayCollect: operator.result,
    cutoff: terms.cutoff,
    places: terms.maxParticipants,
    joinPrice8: terms.joinPrice8,
    // A source that fails would make the join fail too, and is no reason to give up here.
    prices: prices.map((read, i): Omit<PriceSource, 'address' | 'demo'> => {
      const [price8, updatedAt] = read.status === 'success' ? read.result : [null, null];
      return {
        price8,
        updatedAt: updatedAt === null ? null : Number(updatedAt),
        maxAge: terms.maxAges[i] ?? 0,
        readAt: time,
      };
    }),
  };
}

export type Obstacle = 'joined' | 'closed' | 'full' | 'price' | 'permission';

/** Why the contract would refuse the join, or `null`. */
export function joinObstacle(read: Awaited<ReturnType<typeof readBeforeJoin>>): Obstacle | null {
  if (read.joined) return 'joined';
  if (read.phase !== Phase.Joining || read.time >= read.cutoff) return 'closed';
  if (read.participants >= read.places) return 'full';
  if (read.prices.some((one) => sourceHealth(one) !== 'fresh' || (one.price8 ?? 0n) <= read.joinPrice8)) return 'price';
  return read.mayCollect ? null : 'permission';
}

/** Network fees for these transactions, at most, in wei. */
export const feesFor = (kinds: readonly Kind[], gasPrice: bigint) =>
  kinds.reduce((sum, kind) => sum + GAS[kind], 0n) * gasPrice;
