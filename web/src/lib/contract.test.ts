import { createPublicClient, custom } from 'viem';
import { bscTestnet } from 'viem/chains';
import { beforeEach, expect, test } from 'vitest';

import { answerRpc, SOURCES, type MockState } from '../../tests/mockChain';
import { quietCoverAbi } from './abi';
import { ADDRESSES } from './config';
import { chainOffset, fetchRounds, keepNewer, readAtOrAfter, type Snapshot } from './contract';

/** The node answers each request at the next of `blocks`, then stays at the last. */
let requests: number;
let blocks: bigint[];
let state: MockState;

beforeEach(() => {
  requests = 0;
  blocks = [100n];
  const price = { price8: 99_000_000n, updatedAt: 4_900 };
  state = {
    block: 0n,
    time: 5_100,
    rounds: [
      { cutoff: 10_000, expiry: 20_000, participants: 3 },
      { cutoff: 10_000, expiry: 20_000, source: SOURCES.demo },
    ],
    prices: { [SOURCES.chainlink]: price, [SOURCES.demo]: price },
  };
});

const client = createPublicClient({
  chain: bscTestnet,
  transport: custom({
    request: ({ method, params }: { method: string; params: unknown }) => {
      const block = blocks[Math.min(requests++, blocks.length - 1)]!;
      return Promise.resolve(answerRpc({ ...state, block }, method, params));
    },
  }),
});

const roundCount = { address: ADDRESSES.quietCover, abi: quietCoverAbi, functionName: 'roundCount' } as const;

test('readAtOrAfter returns the values with the block and time they are from', async () => {
  const read = await readAtOrAfter(client, [roundCount], 100n);
  expect(read).toEqual({ block: 100n, time: 5_100, results: [{ status: 'success', result: 2n }] });
  expect(requests).toBe(1);
});

test('readAtOrAfter asks again while the node is behind the block wanted', async () => {
  blocks = [97n, 98n, 101n];
  const read = await readAtOrAfter(client, [roundCount], 100n, { wait: 1 });
  expect(read.block).toBe(101n);
  expect(requests).toBe(3);
});

test('readAtOrAfter gives up with a plain error instead of returning old values', async () => {
  blocks = [97n];
  await expect(readAtOrAfter(client, [roundCount], 100n, { wait: 1, attempts: 3 })).rejects.toThrow(
    'BNB testnet has not caught up to block 100 yet',
  );
  expect(requests).toBe(3);
});

test('readAtOrAfter keeps every call in one request, however many there are', async () => {
  const { results } = await readAtOrAfter(client, Array(60).fill(roundCount), 0n);
  expect(results).toHaveLength(60);
  expect(requests).toBe(1);
});

test('fetchRounds reads every round with the price of each source', async () => {
  const { rounds, block, time } = await fetchRounds(client, 0n);
  expect({ block, time }).toEqual({ block: 100n, time: 5_100 });
  expect(rounds.map(({ id }) => id)).toEqual([0, 1]);
  expect(rounds[0]).toMatchObject({ coin: 'USDT', cutoff: 10_000, readAt: 5_100, phase: 0, participants: 3 });
  expect(rounds[0]!.sources).toEqual([
    {
      address: ADDRESSES.chainlinkSource,
      maxAge: 93_600,
      demo: false,
      price8: 99_000_000n,
      updatedAt: 4_900,
      readAt: 5_100,
    },
  ]);
  expect(rounds[1]!.sources[0]!.demo).toBe(true);
});

test('fetchRounds copes with a contract that has no rounds yet', async () => {
  state.rounds = [];
  expect((await fetchRounds(client, 0n)).rounds).toEqual([]);
});

test('fetchRounds leaves out a round that cannot be read, and says which', async () => {
  state.rounds[0] = undefined;
  const { rounds, unread } = await fetchRounds(client, 0n);
  expect(rounds.map(({ id }) => id)).toEqual([1]);
  expect(unread).toEqual([0]);
});

test('fetchRounds keeps a round whose price source fails, without a price', async () => {
  state.prices[SOURCES.chainlink] = undefined;
  const { rounds } = await fetchRounds(client, 0n);
  expect(rounds[0]!.sources[0]).toMatchObject({ demo: null, price8: null, updatedAt: null });
  expect(rounds[1]!.sources[0]!.price8).toBe(99_000_000n);
});

const snapshot = (block: bigint, offset = 0): Snapshot => ({ block, time: 0, offset, rounds: [], unread: [] });

test('keepNewer never replaces what is shown with an earlier block', () => {
  expect(keepNewer(snapshot(10n), snapshot(9n)).block).toBe(10n);
  expect(keepNewer(snapshot(10n), snapshot(11n)).block).toBe(11n);
  expect(keepNewer(undefined, snapshot(9n)).block).toBe(9n);
});

test('chainOffset ignores small differences, so that countdowns do not jump', () => {
  expect(chainOffset(1_100, 1_000_000, undefined)).toBe(100);
  expect(chainOffset(1_098, 1_000_000, 100)).toBe(100);
  expect(chainOffset(1_200, 1_000_000, 100)).toBe(200);
});
