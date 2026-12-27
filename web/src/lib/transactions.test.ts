import { createPublicClient, custom } from 'viem';
import { bscTestnet } from 'viem/chains';
import { beforeEach, expect, test } from 'vitest';

import { followUp, parsePending, UNKNOWN_AFTER, type Pending } from './transactions';

const hash = `0x${'12'.repeat(32)}` as const;
const pending: Pending = { kind: 'join', hash, sentAt: 1_000 };

/** What the node knows. */
let node: { receipt?: 'success' | 'reverted'; transaction?: boolean; count: number };
beforeEach(() => {
  node = { transaction: true, count: 7 };
});

const zero = `0x${'0'.repeat(64)}`;
const address = '0x00000000000000000000000000000000000000a1';
const client = createPublicClient({
  chain: bscTestnet,
  transport: custom(
    {
      request: ({ method }: { method: string }) => {
        const answers: Record<string, unknown> = {
          eth_chainId: '0x61',
          eth_blockNumber: '0x64',
          eth_getTransactionCount: `0x${node.count.toString(16)}`,
          eth_getTransactionReceipt: node.receipt
            ? {
                status: node.receipt === 'success' ? '0x1' : '0x0',
                blockNumber: '0x5a',
                transactionHash: hash,
                logs: [],
              }
            : null,
          eth_getTransactionByHash: node.transaction
            ? { hash, nonce: '0x7', from: address, blockHash: zero, blockNumber: null, value: '0x0', gas: '0x1' }
            : null,
        };
        return Promise.resolve(answers[method]);
      },
    },
    { retryCount: 0 },
  ),
});
const follow = (at = 2_000, change: Partial<Pending> = {}) => followUp(client, address, { ...pending, ...change }, at);

test('a mined transaction ends the wait, with the block to read from', async () => {
  node.receipt = 'success';
  expect(await follow()).toEqual({ state: 'mined', status: 'success', blockNumber: 90n });
  node.receipt = 'reverted';
  expect(await follow()).toMatchObject({ state: 'mined', status: 'reverted' });
});

test('while it waits, its number is noted', async () => {
  expect(await follow()).toEqual({ state: 'waiting', nonce: 7 });
});

test('one that was sped up or cancelled in the wallet ends the wait too', async () => {
  node.count = 8;
  node.transaction = false;
  expect(await follow(3_000, { nonce: 7, missingSince: 2_000 })).toEqual({ state: 'replaced', blockNumber: 100n });
});

test('one node lagging behind another does not make a transaction look replaced', async () => {
  node.count = 8;
  node.transaction = false;
  expect(await follow(2_000, { nonce: 7 })).toEqual({ state: 'waiting', nonce: 7, missingSince: 2_000 });
});

test('one that was seen and then dropped by the network may be given up after a while', async () => {
  node.transaction = false;
  const missing = { nonce: 7, missingSince: 500_000 };
  expect(await follow(500_000, { nonce: 7 })).toEqual({ state: 'waiting', ...missing });
  expect(await follow(500_000 + UNKNOWN_AFTER - 1, missing)).toEqual({ state: 'waiting', ...missing });
  expect(await follow(500_000 + UNKNOWN_AFTER, missing)).toEqual({ state: 'unknown' });
  node.transaction = true;
  expect(await follow(500_000 + UNKNOWN_AFTER, missing)).toEqual({ state: 'waiting', nonce: 7 });
});

test('one the network has not heard of is given time before anyone may stop waiting', async () => {
  node.transaction = false;
  expect(await follow(pending.sentAt + UNKNOWN_AFTER - 1)).toMatchObject({ state: 'waiting' });
  expect(await follow(pending.sentAt + UNKNOWN_AFTER)).toEqual({ state: 'unknown' });
});

test('what is kept in the browser is read back, and anything else is ignored', () => {
  expect(parsePending(JSON.stringify(pending))).toEqual(pending);
  for (const text of [null, '', '{', '{}', '[]', '{"kind":"join","hash":"0x12","sentAt":1}']) {
    expect(parsePending(text)).toBeNull();
  }
});
