import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  closeAndFinish,
  collect,
  contractBalance,
  decrypt64,
  deployCover,
  fund,
  increaseTime,
  join,
  roundTerms,
  UNIT,
  viem,
  type Cover,
  type Feed,
  type Harness,
  type Token,
} from './helpers.js';
import { expectedPayouts, member, type Member } from './model.js';

void describe('QuietCover investors in a round that is not triggered', async function () {
  const wallets = await viem.getWalletClients();
  const [owner, , ...users] = wallets.map((w) => w.account.address);

  let token: Token;
  let cover: Cover;
  let harness: Harness;
  let feed: Feed;

  beforeEach(async () => {
    ({ token, feed } = await deployCover());
    harness = await viem.deployContract('QuietCoverHarness', [token.address]);
    cover = await viem.getContractAt('QuietCover', harness.address);
  });

  /**
   * Settles a round of these buyers and investors, amounts in the token's smallest unit, without a
   * trigger. Checks what the contract worked out and paid against the clear model, and returns what
   * the investors got.
   */
  async function run(rateBps: number, buyers: bigint[], investors: bigint[], terms: object = {}) {
    await cover.write.createRound([{ ...(await roundTerms(feed.address)), maxParticipants: 8, rateBps, ...terms }]);
    const rate = BigInt(rateBps);
    const members: Member[] = [
      ...buyers.map((amount) => member(true, amount, rate)),
      ...investors.map((amount) => member(false, amount, rate)),
    ];
    for (const [i, m] of members.entries()) {
      await fund(token, cover, users[i], m.paid);
      await join(cover, 0n, users[i], m.isBuyer, m.amount);
    }
    await closeAndFinish(cover, 0n);
    await increaseTime(3600);
    await cover.write.settle([0n]);

    const expected = expectedPayouts(members, rate, false);
    await harness.write.revealPayRate([0n]);
    assert.equal(await decrypt64(await harness.read.getPayRate([0n]), harness.address, owner), expected.payRate);
    const payouts: bigint[] = [];
    for (const [i] of members.entries()) payouts.push((await collect(cover, 0n, users[i])).payout);
    assert.deepEqual(payouts, expected.payouts);
    assert.equal(await contractBalance(harness, token, owner), expected.paid - expected.total);
    assert.ok(expected.total <= expected.paid);
    return payouts.slice(buyers.length);
  }

  const units = (...amounts: bigint[]) => amounts.map((amount) => amount * UNIT);

  void it('pays the rehearsal round: 20 of premium on deposits of 5,000, 3,000 and 2,000', async () => {
    const got = await run(200, units(500n, 300n, 200n), units(5_000n, 3_000n, 2_000n));

    // The exact shares are 10, 6 and 4. Before, they were 9.765625, 5.859375 and 3.90625.
    assert.deepEqual(got, [5_009_994_506n, 3_005_996_704n, 2_003_997_802n]);
  });

  void it('pays something from a barely used pool, which used to earn nothing', async () => {
    // 0.06 of premium on 30,000 of capital, 0.02 of it to each investor if exact.
    const got = await run(200, units(1n, 1n, 1n), units(10_000n, 10_000n, 10_000n));

    assert.deepEqual(got, Array<bigint>(3).fill(10_000n * UNIT + 19_073n));
  });

  // [rate, what deposits of 5,000, 3,000 and 2,000 earn on cover of 1,000]
  const rates: [number, bigint[]][] = [
    // Exact: 0.05, 0.03 and 0.02.
    [1, [49_993n, 29_996n, 19_997n]],
    // Exact: 50, 30 and 20.
    [1_000, [49_972_534n, 29_983_520n, 19_989_013n]],
  ];
  for (const [rate, earned] of rates) {
    void it(`works at a rate of ${String(rate)} bps`, async () => {
      const got = await run(rate, units(500n, 300n, 200n), units(5_000n, 3_000n, 2_000n));

      assert.deepEqual(got, [5_000n * UNIT + earned[0], 3_000n * UNIT + earned[1], 2_000n * UNIT + earned[2]]);
    });
  }

  // Premiums of just over one unit round up to 2, the most that rounding can add. At 625 bps the
  // rate times 2^shift is exactly 10,000, and 16 units cost exactly 1. At 626 bps they cost 1.0016.
  for (const [rate, amount, minAmount] of [
    [625, 17n, 16n],
    [626, 16n, 16n],
    [1_000, 11n, 10n],
  ] as const) {
    void it(`keeps the gain in range when premiums are rounded up the most, at ${String(rate)} bps`, async () => {
      const three = [amount, amount, amount];
      await run(rate, three, three, { minAmount });
    });
  }

  void it('works with the largest pool at 1 bps, where the shift is largest', async () => {
    const max = 2n ** 46n;
    const amounts = (count: number) => Array<bigint>(count).fill(max);

    await run(1, amounts(3), amounts(5), { maxAmount: max });
  });
});
