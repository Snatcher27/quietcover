// The rounds a wallet has joined, asked of the contract round by round. That needs no history, which a
// public node may refuse. One request holds them all: at 1,000 rounds it takes a tenth of a second.
import { skipToken, useQuery } from '@tanstack/react-query';
import { zeroHash, type Address, type Hex, type PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { quietCoverAbi } from './abi';
import { ADDRESSES, CHAIN } from './config';
import { minBlock, readAtOrAfter, SHARED, WALLET_KEY } from './contract';

/** What the contract stores for one wallet in one round. Every value is only a reference to a sealed number. */
export interface Position {
  round: number;
  who: Address;
  paid: Hex;
  cover: Hex;
  deposit: Hex;
  /** `null` until its owner has it worked out. */
  filled: Hex | null;
  /** `null` until it is collected. */
  payout: Hex | null;
  collected: boolean;
}

const quietCover = { address: ADDRESSES.quietCover, abi: quietCoverAbi } as const;
const orNull = (handle: Hex) => (handle === zeroHash ? null : handle);

/** Of the pairs of a round and a wallet asked about, those where the wallet has joined. */
export async function fetchPositions(
  client: PublicClient,
  asked: readonly { round: number; who: Address }[],
  minBlock: bigint,
): Promise<{ block: bigint; positions: Position[] }> {
  const { block, results } = await readAtOrAfter(
    client,
    asked.flatMap(({ round, who }) => {
      const args = [BigInt(round), who] as const;
      return [
        { ...quietCover, functionName: 'getPosition', args } as const,
        { ...quietCover, functionName: 'filledCover', args } as const,
        { ...quietCover, functionName: 'lastPayout', args } as const,
      ];
    }),
    minBlock,
  );
  const positions = asked.flatMap(({ round, who }, i): Position[] => {
    const [position, filled, payout] = results.slice(i * 3, i * 3 + 3);
    // Leaving one out would tell its owner that they are not in the round.
    for (const answer of [position, filled, payout])
      if (answer?.status !== 'success') throw answer?.error ?? new Error();
    const [paid, cover, deposit, joined, collected] = position?.result as [Hex, Hex, Hex, boolean, boolean];
    if (!joined) return [];
    return [
      {
        round,
        who,
        paid,
        cover,
        deposit,
        filled: orNull(filled?.result as Hex),
        payout: orNull(payout?.result as Hex),
        collected,
      },
    ];
  });
  return { block, positions };
}

/**
 * Every position of `account`, newest first, or `undefined` while none is as new as its last transaction, or without
 * an account.
 */
export function usePositions(account: Address | undefined) {
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const query = useQuery({
    queryKey: [...WALLET_KEY, account, 'positions'],
    queryFn: !account
      ? skipToken
      : async () => {
          const { block, results } = await readAtOrAfter(
            client,
            [{ ...quietCover, functionName: 'roundCount' }],
            minBlock(),
          );
          const [count] = results;
          if (count.status !== 'success') throw count.error;
          const asked = Array.from({ length: Number(count.result) }, (_, round) => ({ round, who: account }));
          return fetchPositions(client, asked.reverse(), block);
        },
    refetchInterval: ({ state }) => (state.data ? 15_000 : false),
    staleTime: SHARED,
    retry: false,
  });
  const isCurrent = query.data && query.data.block >= minBlock();
  return { ...query, positions: isCurrent ? query.data.positions : undefined };
}

/** The positions of the wallets given in one round. */
export function useRoundPositions(round: number, wallets: readonly Address[]) {
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  return useQuery({
    queryKey: [...WALLET_KEY, 'round', round, ...wallets],
    queryFn: () =>
      fetchPositions(
        client,
        wallets.map((who) => ({ round, who })),
        minBlock(),
      ),
    enabled: wallets.length > 0,
    refetchInterval: ({ state }) => (state.data ? 15_000 : false),
    retry: false,
  });
}
