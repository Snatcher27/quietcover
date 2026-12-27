import { createPublicClient, custom, encodeEventTopics, toHex, type Hex } from 'viem';
import { bscTestnet } from 'viem/chains';
import { beforeEach, expect, test } from 'vitest';

import { quietCoverAbi } from './abi';
import { findJoins } from './findJoins';

const cover = '0x00000000000000000000000000000000000000c0';
const wallet = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;

/** A chain with a block every half second, up to `head`. */
let node: {
  blocks: number;
  head: number;
  events: { block: number; who?: Hex }[];
  asked: [number, number][];
  times: boolean;
};
const timeOf = (block: number) => 1_000_000 + Math.floor(block / 2);
beforeEach(() => {
  node = { blocks: 0, head: 1_000_000, events: [], asked: [], times: true };
});

const client = createPublicClient({
  chain: bscTestnet,
  transport: custom(
    {
      request: ({ method, params }: { method: string; params: unknown[] }) => {
        if (method === 'eth_getBlockByNumber') {
          node.blocks++;
          const block = params[0] === 'latest' ? node.head : Number(params[0]);
          return Promise.resolve({ number: toHex(block), timestamp: toHex(timeOf(block)), transactions: [] });
        }
        if (method !== 'eth_getLogs') throw new Error(method);
        const [{ fromBlock, toBlock }] = params as [{ fromBlock: Hex; toBlock: Hex }];
        const [from, to] = [Number(fromBlock), toBlock === ('latest' as Hex) ? node.head : Number(toBlock)];
        node.asked.push([from, to]);
        if (to - from > 10_000) throw new Error('query exceeds max block range 10000');
        const found = node.events.filter(({ block }) => block >= from && block <= to);
        return Promise.resolve(
          found.map(({ block, who }) => ({
            address: cover,
            topics: who
              ? encodeEventTopics({ abi: quietCoverAbi, eventName: 'Joined', args: { id: 2n, who } })
              : encodeEventTopics({ abi: quietCoverAbi, eventName: 'RoundCreated', args: { id: 2n } }),
            data: '0x',
            blockNumber: toHex(block),
            logIndex: '0x0',
            transactionHash: hash(block),
            ...(node.times && { blockTimestamp: toHex(timeOf(block)) }),
          })),
        );
      },
    },
    { retryCount: 0 },
  ),
});
const find = (count: number, until: number) => findJoins(client, cover, { id: 2, count, until });

test('a round that nobody joined needs no search', async () => {
  expect(await find(0, timeOf(500_000))).toEqual({ joins: [], complete: true });
  expect(node.asked).toEqual([]);
});

test('joins of a finished round are found from its cutoff backwards, oldest first, in pieces the node allows', async () => {
  node.events = [{ block: 470_000 }, { block: 480_100, who: wallet(1) }, { block: 499_990, who: wallet(2) }];
  expect(await find(2, timeOf(500_000))).toEqual({
    joins: [
      { who: wallet(1), hash: hash(480_100), block: 480_100, time: timeOf(480_100) },
      { who: wallet(2), hash: hash(499_990), block: 499_990, time: timeOf(499_990) },
    ],
    complete: true,
  });
  // Neither the long time since then nor what came before the round was searched.
  expect(Math.max(...node.asked.map(([, to]) => to))).toBeLessThan(502_000);
  expect(node.asked.length).toBeLessThanOrEqual(5);
});

test('the search ends where the round was created, and says if the node left joins out', async () => {
  node.events = [{ block: 990_000 }, { block: 995_000, who: wallet(1) }];
  expect(await find(3, timeOf(1_000_100))).toMatchObject({ joins: [{ who: wallet(1) }], complete: false });
  expect(node.asked.length).toBeLessThanOrEqual(5);
});

test('a node that does not give times with its logs is asked for the blocks', async () => {
  node.times = false;
  node.events = [{ block: 999_000, who: wallet(1) }];
  expect((await find(1, timeOf(1_000_000))).joins[0]?.time).toBe(timeOf(999_000));
});

test('a node that is behind is asked for its newest block only once', async () => {
  node.events = [{ block: 999_000, who: wallet(1) }];
  expect((await find(1, timeOf(1_000_200))).complete).toBe(true);
  expect(node.blocks).toBe(1);
});
