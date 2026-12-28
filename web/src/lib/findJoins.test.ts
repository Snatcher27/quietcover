import { createPublicClient, custom, encodeEventTopics, toHex, type Hex } from 'viem';
import { bscTestnet } from 'viem/chains';
import { beforeEach, expect, test } from 'vitest';

import { quietCoverAbi } from './abi';
import { findJoins, type Pieces } from './findJoins';

const cover = '0x00000000000000000000000000000000000000c0';
const wallet = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;

/** A chain with a block every half second, up to `head`. */
let node: {
  blocks: number;
  head: number;
  events: { block: number; who?: Hex; id?: bigint }[];
  asked: [number, number][];
  times: boolean;
  down: boolean;
};
let pieces: Pieces;
const timeOf = (block: number) => 1_000_000 + Math.floor(block / 2);
beforeEach(() => {
  node = { blocks: 0, head: 1_000_000, events: [], asked: [], times: true, down: false };
  pieces = new Map();
});

const client = createPublicClient({
  chain: bscTestnet,
  transport: custom(
    {
      request: ({ method, params }: { method: string; params: unknown[] }) => {
        if (node.down) throw new Error('The node is down');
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
          found.map(({ block, who, id = 2n }) => ({
            address: cover,
            topics: who
              ? encodeEventTopics({ abi: quietCoverAbi, eventName: 'Joined', args: { id, who } })
              : encodeEventTopics({ abi: quietCoverAbi, eventName: 'RoundCreated', args: { id } }),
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
const base = { id: 2, from: 0, known: [] };
const find = (count: number, until: number, part: Partial<Parameters<typeof findJoins>[2]> = {}) =>
  findJoins(client, cover, { ...base, count, until, ...part }, pieces);
const joinAt = (block: number, n: number) => ({ who: wallet(n), hash: hash(block), block, time: timeOf(block) });

test('a round that nobody joined needs no search', async () => {
  expect(await find(0, timeOf(500_000))).toEqual({ joins: [], complete: true });
  expect(node.asked).toEqual([]);
});

test('joins are found forwards from where the round began, oldest first, in pieces the node allows', async () => {
  node.events = [{ block: 470_000 }, { block: 480_100, who: wallet(1) }, { block: 499_990, who: wallet(2) }];
  expect(await find(2, timeOf(500_000), { began: timeOf(470_000) })).toEqual({
    joins: [joinAt(480_100, 1), joinAt(499_990, 2)],
    complete: true,
  });
  expect(Math.min(...node.asked.map(([from]) => from))).toBeGreaterThan(450_000);
  expect(Math.max(...node.asked.map(([, to]) => to))).toBeLessThan(502_000);
});

test('a wrong guess of when the round began does not lose a join', async () => {
  node.events = [{ block: 300_000 }, { block: 300_050, who: wallet(1) }, { block: 480_100, who: wallet(2) }];
  expect(await find(2, timeOf(500_000), { began: timeOf(470_000) })).toMatchObject({ complete: true });
});

test('what the site has recorded is not asked for again, also after 45 days and for many rounds', async () => {
  node.head = 10_000_000;
  const known = [joinAt(1_000, 1), joinAt(1_020, 2)];
  expect(await find(2, timeOf(9_000_000), { known, from: 50_000 })).toEqual({ joins: known, complete: true });
  expect(node.asked).toEqual([]);
  expect(node.blocks).toBe(0);
  // Someone joined after that: the search starts there.
  node.events = [
    { block: 1_000, who: wallet(1) },
    { block: 60_000, who: wallet(3) },
  ];
  expect(await find(3, timeOf(9_000_000), { known, from: 50_000 })).toEqual({
    joins: [...known, joinAt(60_000, 3)],
    complete: true,
  });
  expect(node.asked.length).toBeLessThanOrEqual(4);
});

test('a search that finds nothing ends after a while, and goes on from there when asked again', async () => {
  node.head = 4_000_000;
  node.events = [{ block: 2_500_000, who: wallet(1) }];
  expect(await find(1, timeOf(4_000_000))).toEqual({ joins: [], complete: false });
  const first = node.asked.length;
  expect(first).toBeLessThanOrEqual(180);
  expect(await find(1, timeOf(4_000_000))).toMatchObject({ complete: true });
  // No piece was asked for twice.
  expect(new Set(node.asked.map(([from]) => from)).size).toBe(node.asked.length);
});

test('pieces are shared by all rounds, but the joins of another round are not mixed in', async () => {
  node.events = [
    { block: 480_000, who: wallet(1) },
    { block: 480_010, who: wallet(9), id: 3n },
  ];
  const began = timeOf(479_000);
  expect((await find(1, timeOf(500_000), { began })).joins).toEqual([joinAt(480_000, 1)]);
  const asked = node.asked.length;
  expect((await find(1, timeOf(500_000), { began, id: 3 })).joins).toEqual([joinAt(480_010, 9)]);
  // Only the newest piece, which may have changed, is asked for again.
  expect(node.asked.length).toBeLessThanOrEqual(asked + 1);
});

test('a node that stops answering does not lose what is known, and says so if nothing is', async () => {
  node.down = true;
  const known = [joinAt(1_000, 1)];
  expect(await find(2, timeOf(500_000), { known, from: 2_000 })).toEqual({ joins: known, complete: false });
  await expect(find(2, timeOf(500_000))).rejects.toThrow('down');
});

test('a node that does not give times with its logs is asked for the blocks', async () => {
  node.times = false;
  node.events = [{ block: 999_000, who: wallet(1) }];
  expect((await find(1, timeOf(1_000_000), { from: 990_000 })).joins[0]?.time).toBe(timeOf(999_000));
});

test('a node that is behind is asked for its newest block only once', async () => {
  node.events = [{ block: 999_000, who: wallet(1) }];
  expect((await find(1, timeOf(1_000_200), { from: 990_000 })).complete).toBe(true);
  expect(node.blocks).toBe(1);
});
