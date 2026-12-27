import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  decrypt64,
  deployCover,
  encryptJoin,
  fund,
  increaseTime,
  join,
  plaintextStore,
  publicDecryptBool,
  roundTerms,
  storageWrites,
  UNIT,
  viem,
} from './helpers.js';

void describe('test helpers', async function () {
  const [alice] = await viem.getWalletClients();
  const user = alice.account.address;
  const publicClient = await viem.getPublicClient();

  for (const isBuyer of [true, false]) {
    void it(`encryptJoin and publicDecryptBool round-trip with isBuyer = ${String(isBuyer)}`, async function () {
      const harness = await viem.deployContract('RatioHarness');
      const join = await encryptJoin(harness.address, user, isBuyer, 1_234_567n);
      await harness.write.echoJoin([join.side, join.amount, join.proof]);

      assert.equal(await decrypt64(await harness.read.amount(), harness.address, user), 1_234_567n);

      const side = await harness.read.side();
      const decrypted = await publicDecryptBool(side);
      assert.equal(decrypted.value, isBuyer);
      // Simulating throws unless the contract accepts the KMS proof.
      await harness.simulate.verify([[side], decrypted.cleartexts, decrypted.proof]);
    });
  }

  void it('storageWrites names the contract whose storage each write changed', async function () {
    const { token, cover, feed } = await deployCover();
    await cover.write.createRound([await roundTerms(feed.address)]);
    await fund(token, cover, user, 100n * UNIT);
    const writes = await storageWrites(await join(cover, 0n, user, true, UNIT));

    // The chain itself confirms it: each address holds the last value written to each slot.
    const last = new Map(writes.map((w) => [`${w.address} ${w.slot}`, w]));
    for (const { address, slot, value } of last.values()) {
      assert.equal(BigInt((await publicClient.getStorageAt({ address, slot })) ?? '0x0'), BigInt(value));
    }
    const written = new Set(writes.map((w) => w.address.toLowerCase()));
    for (const address of [cover.address, token.address, await plaintextStore(cover.address)]) {
      assert.ok(written.has(address.toLowerCase()), address);
    }
  });

  void it('increaseTime moves the chain clock forward', async function () {
    const start = (await publicClient.getBlock()).timestamp;
    await increaseTime(3600);
    assert.ok((await publicClient.getBlock()).timestamp >= start + 3600n);
  });
});
