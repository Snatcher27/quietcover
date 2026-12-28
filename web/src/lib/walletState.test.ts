import { createPublicClient, custom, zeroHash } from 'viem';
import { bscTestnet } from 'viem/chains';
import { beforeEach, expect, test } from 'vitest';

import { answerRpc, SOURCES, type MockState, type MockWallet } from '../../tests/mockChain';
import { GAS, GAS_PRICE } from './network';
import { feesFor, fetchWallet, joinObstacle, OPERATOR_MARGIN, readBeforeJoin } from './walletState';

const NOW = 5_000;
const ACCOUNT = '0x00000000000000000000000000000000000000A1';
const HANDLE = `0x${'ab'.repeat(32)}` as const;

let state: MockState & { wallet: MockWallet };

beforeEach(() => {
  state = {
    block: 100n,
    time: NOW,
    rounds: [{ cutoff: NOW + 600, expiry: NOW + 6_000, participants: 3 }],
    prices: { [SOURCES.chainlink]: { price8: 99_920_000n, updatedAt: NOW - 60 } },
    wallet: {
      tbnb: 5n,
      ordinary: 70n,
      allowance: 60n,
      balance: HANDLE,
      operatorUntil: NOW + 3_600,
      joined: false,
      sent: { mined: 4, all: 4 },
    },
  };
});

const client = createPublicClient({
  chain: bscTestnet,
  transport: custom(
    {
      request: ({ method, params }: { method: string; params: unknown }) =>
        new Promise((resolve) => {
          resolve(answerRpc(state, method, params));
        }),
    },
    { retryCount: 0 },
  ),
});
const read = () => fetchWallet(client, ACCOUNT, 0, 100n);

test('reads everything the next step depends on', async () => {
  expect(await read()).toMatchObject({
    account: ACCOUNT,
    block: 100n,
    tbnb: 5n,
    ordinary: 70n,
    allowance: 60n,
    balance: HANDLE,
    hasOperator: true,
    joined: false,
    busy: false,
  });
});

test('a wallet that never held private money has no balance to open', async () => {
  state.wallet.balance = zeroHash;
  expect((await read()).balance).toBeNull();
});

test('a permission about to run out does not count', async () => {
  state.wallet.operatorUntil = NOW + OPERATOR_MARGIN - 1;
  expect((await read()).hasOperator).toBe(false);
  state.wallet.operatorUntil = NOW + OPERATOR_MARGIN;
  expect((await read()).hasOperator).toBe(true);
});

test('a node that cannot look ahead still tells whether the permission holds now', async () => {
  state.fixedTime = true;
  expect((await read()).hasOperator).toBe(true);
  state.wallet.operatorUntil = NOW - 1;
  expect((await read()).hasOperator).toBe(false);
});

test('a transaction still waiting is noticed, whoever sent it', async () => {
  state.wallet.sent.all = 5;
  expect((await read()).busy).toBe(true);
});

test('readBeforeJoin finds what would make the join fail', async () => {
  const obstacle = async () => joinObstacle(await readBeforeJoin(client, ACCOUNT, 0, [SOURCES.chainlink], 100n));
  expect(await obstacle()).toBeNull();
  state.wallet.operatorUntil = NOW - 1;
  expect(await obstacle()).toBe('permission');
  for (const price of [
    { price8: 99_000_000n, updatedAt: NOW },
    { price8: 99_920_000n, updatedAt: NOW - 93_601 },
    undefined,
  ]) {
    state.prices[SOURCES.chainlink] = price;
    expect(await obstacle()).toBe('price');
  }
  state.rounds = [{ cutoff: NOW + 600, expiry: NOW + 6_000, participants: 20 }];
  expect(await obstacle()).toBe('full');
  state.wallet.joined = true;
  expect(await obstacle()).toBe('joined');
  state.wallet.joined = false;
  state.time = NOW + 600;
  expect(await obstacle()).toBe('closed');
  state.time = NOW;
  state.rounds = [{ cutoff: NOW + 600, expiry: NOW + 6_000, phase: 1 }];
  expect(await obstacle()).toBe('closed');
});

test('fees follow the network price, and are never taken for less than the usual one', async () => {
  expect((await read()).gasPrice).toBe(GAS_PRICE);
  state.gasPrice = GAS_PRICE * 3n;
  const { gasPrice } = await read();
  expect(gasPrice).toBe(GAS_PRICE * 3n);
  expect(feesFor(['mint', 'join'], gasPrice)).toBe((GAS.mint + GAS.join) * GAS_PRICE * 3n);
});
