import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decrypt64, encryptJoin, increaseTime, publicDecryptBool, viem } from './helpers.js';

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

  void it('increaseTime moves the chain clock forward', async function () {
    const start = (await publicClient.getBlock()).timestamp;
    await increaseTime(3600);
    assert.ok((await publicClient.getBlock()).timestamp >= start + 3600n);
  });
});
