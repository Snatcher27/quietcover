import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

import { decrypt64, encrypt64, transactionHCU, viem } from './helpers.js';

/** splitmix64, so the random pairs are the same on every run. */
function seededRandom(seed: bigint): () => bigint {
  let state = seed;
  return () => {
    state = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n);
    let z = state;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return z ^ (z >> 31n);
  };
}

/** 20 pairs with `d` in [1, 2^49], spread across magnitudes, and `n` in [0, 2d). */
function randomPairs(): [bigint, bigint][] {
  const random = seededRandom(2026n);
  return Array.from({ length: 20 }, () => {
    const d = 1n + (random() % (1n << (1n + (random() % 49n))));
    return [random() % (2n * d), d];
  });
}

const fixedPairs: [bigint, bigint][] = [
  [1n, 1n],
  [1n, 3n],
  [10_020_000_000n, 10_000_000_000n],
  [9_020_000_000n, 10_000_000_000n],
  [2n ** 49n, 2n ** 49n],
  [0n, 5n],
  [2n ** 50n - 1n, 2n ** 49n],
];

void describe('EncryptedRatio', async function () {
  const [alice] = await viem.getWalletClients();
  const user = alice.account.address;
  const deploy = () => viem.deployContract('RatioHarness');
  let harness: Awaited<ReturnType<typeof deploy>>;

  before(async () => {
    harness = await deploy();
  });

  async function compute(n: bigint, d: bigint) {
    const encryptedN = await encrypt64(harness.address, user, n);
    const encryptedD = await encrypt64(harness.address, user, d);
    return harness.write.compute([encryptedN.handle, encryptedN.proof, encryptedD.handle, encryptedD.proof]);
  }

  for (const [n, d] of [...fixedPairs, ...randomPairs()]) {
    void it(`ratio(${String(n)}, ${String(d)})`, async function () {
      await compute(n, d);
      const result = await decrypt64(await harness.read.result(), harness.address, user);
      assert.equal(result, (n << 14n) / d);
    });
  }

  void it('stays within the per-transaction HCU limits', async function () {
    const { total, depth } = await transactionHCU(await compute(10_020_000_000n, 10_000_000_000n));
    assert.ok(total > 0 && total < 20_000_000);
    assert.ok(depth > 0 && depth < 5_000_000);
  });
});
