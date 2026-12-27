import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { zeroHash, type Address, type Hex } from 'viem';

import {
  assertUnreadable,
  chainTime,
  closeAndFinish,
  collect,
  contractBalance,
  decrypt64,
  decryptEnough,
  decryptPosition,
  deployCover,
  finishClosing,
  fund,
  increaseTime,
  inOneBlock,
  join,
  ownExecution,
  plaintextStorageGap,
  roundTerms,
  setNextBlockTime,
  tokenBalance,
  transactionHCU,
  triggerRounds,
  UNIT,
  viem,
  type Cover,
  type Feed,
  type Harness,
  type Token,
} from './helpers.js';

const [TRIGGERED, CANCELLED, SETTLED] = [3, 4, 5];
/** The timers of `roundTerms`. */
const LOW_FOR = 600;
const MAX_GAP = 300;
const WEEK = 7 * 24 * 3600;
const FUNDS = 100_000n * UNIT;

void describe('QuietCover settling and collecting', async function () {
  const wallets = await viem.getWalletClients();
  const [owner, outsider, ...users] = wallets.map((w) => w.account.address);
  const buyers = users.slice(0, 3);
  const investors = users.slice(3, 6);
  const extra = users[6];
  const everyone = [...buyers, ...investors];
  const publicClient = await viem.getPublicClient();

  let token: Token;
  let cover: Cover;
  let harness: Harness;
  let feed: Feed;
  let expiry: number;

  beforeEach(async () => {
    ({ token, feed } = await deployCover());
    harness = await viem.deployContract('QuietCoverHarness', [token.address]);
    cover = await viem.getContractAt('QuietCover', harness.address);
    await createRound();
  });

  async function createRound() {
    const terms = { ...(await roundTerms(feed.address)), maxParticipants: 8 };
    expiry = terms.expiry;
    await cover.write.createRound([terms]);
  }

  async function enter(id: bigint, user: Address, isBuyer: boolean, amount: bigint) {
    await fund(token, cover, user, FUNDS);
    await join(cover, id, user, isBuyer, amount * UNIT);
  }

  /** Three buyers asking for these amounts of cover and three investors giving these. */
  async function fill(id = 0n, asked = [500n, 300n, 200n], capital = [5_000n, 3_000n, 2_000n]) {
    for (const [i, amount] of asked.entries()) await enter(id, buyers[i], true, amount);
    for (const [i, amount] of capital.entries()) await enter(id, investors[i], false, amount);
  }

  /** Takes a joined round to Settled, with or without a trigger. */
  async function settle(id: bigint, triggered: boolean) {
    await closeAndFinish(cover, id);
    if (triggered) await triggerRounds(cover, feed, [id]);
    else await increaseTime(3600);
    await cover.write.settle([id]);
  }

  async function phase(id = 0n): Promise<number> {
    const [, current] = await cover.read.getRound([id]);
    return current;
  }

  /** Collects as `user` and checks that the tokens arrived are exactly what `lastPayout` says. */
  async function collectChecked(id: bigint, user: Address): Promise<bigint> {
    const before = await tokenBalance(token, user);
    const { payout } = await collect(cover, id, user);
    assert.equal((await tokenBalance(token, user)) - before, payout);
    return payout;
  }

  /**
   * A payout made of `components`, in whole units. Each may be rounded down by at most one part in
   * 2^14 of `base`, which is what was paid or the cover asked, plus one unit.
   */
  function assertPayout(actual: bigint, components: readonly { ideal: bigint; base: bigint }[]) {
    let ideal = 0n;
    let slack = 0n;
    for (const component of components) {
      ideal += component.ideal * UNIT;
      slack += (component.base * UNIT) / (1n << 14n) + 1n;
    }
    assert.ok(actual <= ideal && ideal - actual <= slack, `paid ${String(actual)}, ideal ${String(ideal)}`);
  }

  void describe('payouts', () => {
    // Per buyer: premium returned and cover paid. Per investor: what the deposit becomes.
    const cases = [
      {
        name: 'triggered, everything filled',
        triggered: true,
        asked: [500n, 300n, 200n],
        returned: [0n, 0n, 0n],
        covered: [500n, 300n, 200n],
        invested: [4_510n, 2_706n, 1_804n],
      },
      {
        name: 'not triggered, everything filled',
        triggered: false,
        asked: [500n, 300n, 200n],
        returned: [0n, 0n, 0n],
        covered: [0n, 0n, 0n],
        invested: [5_010n, 3_006n, 2_004n],
      },
      {
        name: 'triggered, half filled',
        triggered: true,
        asked: [10_000n, 6_000n, 4_000n],
        returned: [100n, 60n, 40n],
        covered: [5_000n, 3_000n, 2_000n],
        invested: [100n, 60n, 40n],
      },
      {
        name: 'not triggered, half filled',
        triggered: false,
        asked: [10_000n, 6_000n, 4_000n],
        returned: [100n, 60n, 40n],
        covered: [0n, 0n, 0n],
        invested: [5_100n, 3_060n, 2_040n],
      },
    ];
    for (const { name, triggered, asked, returned, covered, invested } of cases) {
      void it(`pays each participant their share when ${name}`, async () => {
        const capital = [5_000n, 3_000n, 2_000n];
        await fill(0n, asked, capital);
        await settle(0n, triggered);
        const held = await contractBalance(harness, token, owner);

        let total = 0n;
        for (const [i, user] of buyers.entries()) {
          const payout = await collectChecked(0n, user);
          const premium = (asked[i] * 2n) / 100n;
          assertPayout(payout, [
            { ideal: returned[i], base: premium },
            { ideal: covered[i], base: asked[i] },
          ]);
          total += payout;
        }
        for (const [i, user] of investors.entries()) {
          const payout = await collectChecked(0n, user);
          assertPayout(payout, [{ ideal: invested[i], base: capital[i] }]);
          total += payout;
        }
        const left = await contractBalance(harness, token, owner);
        assert.equal(held - left, total);
        // Only rounding is left behind.
        assert.ok(left < (held * 2n) / (1n << 14n) + 6n, `left ${String(left)}`);
      });
    }

    void it('pays a triggered round in full when it is only settled after expiry', async () => {
      await fill();
      await closeAndFinish(cover, 0n);
      await triggerRounds(cover, feed, [0n]);
      await increaseTime(2 * WEEK);
      await cover.write.settle([0n]);

      assert.equal(await collectChecked(0n, buyers[0]), 500n * UNIT);
    });

    for (const stuck of [false, true]) {
      const how = stuck ? 'cancelled because it was stuck' : 'with too few buyers';
      void it(`returns exactly what each participant paid to a round ${how}`, async () => {
        await enter(0n, buyers[0], true, 1_000n);
        await enter(0n, buyers[1], true, 300n);
        for (const user of investors) await enter(0n, user, false, 2_000n);
        await fund(token, cover, extra, 1n);
        await join(cover, 0n, extra, true, 1_000n * UNIT);
        if (stuck) {
          await increaseTime(2 * WEEK);
          await cover.write.cancelStuck([0n]);
        } else {
          await closeAndFinish(cover, 0n);
        }
        assert.equal(await phase(), CANCELLED);

        const expected = [20n, 6n, 2_000n, 2_000n, 2_000n].map((amount) => amount * UNIT);
        for (const [i, user] of [buyers[0], buyers[1], ...investors].entries()) {
          assert.equal((await decryptPosition(cover, 0n, user)).paid, expected[i]);
          assert.equal(await collectChecked(0n, user), expected[i]);
        }
        assert.equal(await collectChecked(0n, extra), 0n);
        assert.equal(await contractBalance(harness, token, owner), 0n);
      });
    }

    void it('returns exactly what each participant paid to a round closed too late to trigger', async () => {
      await fill(0n, [10_000n, 6_000n, 4_000n]);
      await increaseTime(3600);
      await cover.write.closeJoining([0n]);
      await setNextBlockTime(expiry - LOW_FOR);
      await finishClosing(cover, 0n);
      assert.equal(await phase(), CANCELLED);
      await viem.assertions.revertWithCustomError(cover.write.settle([0n]), cover, 'WrongPhase');

      // Each buyer paid the whole premium, though only half the cover asked could have been filled.
      const expected = [200n, 120n, 80n, 5_000n, 3_000n, 2_000n].map((amount) => amount * UNIT);
      assert.equal(await contractBalance(harness, token, owner), 10_400n * UNIT);
      for (const [i, user] of everyone.entries()) assert.equal(await collectChecked(0n, user), expected[i]);
      assert.equal(await contractBalance(harness, token, owner), 0n);
    });

    void it('can still trigger a round activated at the last second that allows it', async () => {
      await fill();
      await increaseTime(3600);
      await cover.write.closeJoining([0n]);
      const { cleartexts, proof } = await decryptEnough(cover, 0n);
      const activation = expiry - LOW_FOR - 1;

      /** Publishes a low price one second before `time`, then moves the next block to `time`. */
      async function publishBefore(time: number) {
        await setNextBlockTime(time - 1);
        await feed.write.setPrice([90_000_000n]);
        await setNextBlockTime(time);
      }
      // The first reading has to share the block that activates the round.
      await publishBefore(activation);
      await inOneBlock(async () => [
        await cover.write.finishClosing([0n, cleartexts, proof], { gas: 5_000_000n }),
        await cover.write.observe([0n], { gas: 1_000_000n }),
      ]);
      const [, , , lowSince] = await cover.read.getRound([0n]);
      assert.equal(lowSince, activation);
      for (const time of [activation + MAX_GAP, expiry - 1]) {
        await publishBefore(time);
        await cover.write.observe([0n]);
      }
      assert.equal(await phase(), TRIGGERED);

      await cover.write.settle([0n]);
      assert.equal(await collectChecked(0n, buyers[0]), 500n * UNIT);
    });

    for (const triggered of [true, false]) {
      void it(`pays a full round closed before the cutoff, triggered = ${String(triggered)}`, async () => {
        const terms = { ...(await roundTerms(feed.address)), maxParticipants: 6, closeWhenFull: true };
        await cover.write.createRound([terms]);
        await fill(1n);
        await cover.write.closeJoining([1n]);
        await finishClosing(cover, 1n);

        // Cover runs from here to the expiry set at the start.
        await viem.assertions.revertWithCustomError(cover.write.settle([1n]), cover, 'TooEarly');
        if (triggered) {
          await triggerRounds(cover, feed, [1n]);
          assert.equal(await phase(1n), TRIGGERED);
          await cover.write.settle([1n]);
          assert.ok((await chainTime()) < terms.cutoff);
        } else {
          await cover.write.observe([1n]);
          for (const time of [terms.cutoff, terms.expiry - 1]) {
            await setNextBlockTime(time);
            await viem.assertions.revertWithCustomError(cover.write.settle([1n]), cover, 'TooEarly');
          }
          await setNextBlockTime(terms.expiry);
          await cover.write.settle([1n]);
        }
        const [stored] = await cover.read.getRound([1n]);
        assert.equal(stored.expiry, terms.expiry);

        // Capital 10,000 and premium 20, less 1,000 of cover if triggered.
        const held = await contractBalance(harness, token, owner);
        assert.equal(held, 10_020n * UNIT);
        let total = 0n;
        for (const [i, asked] of [500n, 300n, 200n].entries()) {
          const payout = await collectChecked(1n, buyers[i]);
          assert.equal(payout, triggered ? asked * UNIT : 0n);
          total += payout;
        }
        const invested = triggered ? [4_510n, 2_706n, 1_804n] : [5_010n, 3_006n, 2_004n];
        for (const [i, base] of [5_000n, 3_000n, 2_000n].entries()) {
          const payout = await collectChecked(1n, investors[i]);
          assertPayout(payout, [{ ideal: invested[i], base }]);
          total += payout;
        }
        assert.ok(total <= held, `paid out ${String(total)} of ${String(held)}`);
        assert.equal(await contractBalance(harness, token, owner), held - total);
      });
    }

    void it('returns what each participant paid when a round closed early is never finished', async () => {
      const terms = { ...(await roundTerms(feed.address)), maxParticipants: 6, closeWhenFull: true };
      await cover.write.createRound([terms]);
      await fill(1n);
      await cover.write.closeJoining([1n]);
      assert.ok((await chainTime()) < terms.cutoff);

      // The 7 days still count from the expiry, not from the early closing.
      await setNextBlockTime(terms.expiry + WEEK - 1);
      await viem.assertions.revertWithCustomError(cover.write.cancelStuck([1n]), cover, 'TooEarly');
      await setNextBlockTime(terms.expiry + WEEK);
      await cover.write.cancelStuck([1n]);
      assert.equal(await phase(1n), CANCELLED);

      const expected = [10n, 6n, 4n, 5_000n, 3_000n, 2_000n].map((amount) => amount * UNIT);
      for (const [i, user] of everyone.entries()) assert.equal(await collectChecked(1n, user), expected[i]);
      assert.equal(await contractBalance(harness, token, owner), 0n);
    });

    for (const triggered of [true, false]) {
      void it(`pays a position with nothing paid zero, triggered = ${String(triggered)}`, async () => {
        await fill(0n, [10_000n, 6_000n, 4_000n]);
        await fund(token, cover, extra, 1n);
        await join(cover, 0n, extra, true, 1_000n * UNIT);
        await settle(0n, triggered);

        assert.equal(await collectChecked(0n, extra), 0n);
        assert.equal(await tokenBalance(token, extra), 1n);
      });
    }

    void it('keeps one round fully payable after everything is collected from another', async () => {
      await createRound();
      await fill(0n);
      await fill(1n);
      await closeAndFinish(cover, 0n, 1n);
      await triggerRounds(cover, feed, [0n, 1n]);
      await cover.write.settle([0n]);
      await cover.write.settle([1n]);
      const paid = 10_020n * UNIT;
      assert.equal(await contractBalance(harness, token, owner), 2n * paid);

      let first = 0n;
      for (const user of everyone) first += await collectChecked(0n, user);
      const left = await contractBalance(harness, token, owner);
      assert.equal(left, 2n * paid - first);
      assert.ok(left >= paid);

      let second = 0n;
      for (const user of everyone) second += await collectChecked(1n, user);
      assert.equal(second, first);
      assert.equal(await contractBalance(harness, token, owner), left - second);
    });
  });

  void describe('the largest pool', () => {
    const max = 2n ** 46n;
    const one = 1n << 14n;
    const signers = users.slice(0, 8);
    // Each buyer's premium is 10% of the largest cover, rounded up.
    const premium = (max + 9n) / 10n;

    for (const buyerCount of [5, 3]) {
      for (const triggered of [true, false]) {
        const name = `${String(buyerCount)} buyers, ${String(8 - buyerCount)} investors, triggered = ${String(triggered)}`;
        void it(`settles and pays out exactly with ${name}`, async () => {
          const terms = { ...(await roundTerms(feed.address)), maxAmount: max, maxParticipants: 8, rateBps: 1_000 };
          await cover.write.createRound([terms]);
          for (const [i, user] of signers.entries()) {
            const isBuyer = i < buyerCount;
            const needed = isBuyer ? premium : max;
            await fund(token, cover, user, needed);
            await join(cover, 1n, user, isBuyer, max);
            assert.equal((await decryptPosition(cover, 1n, user)).paid, needed);
          }
          await settle(1n, triggered);

          const capital = BigInt(8 - buyerCount) * max;
          const asked = BigInt(buyerCount) * max;
          const premiums = BigInt(buyerCount) * premium;
          const fill = asked > capital ? (capital * one) / asked : one;
          const kept = (premiums * fill) / one;
          const buyerGets = (premium * (one - fill)) / one + (triggered ? (max * fill) / one : 0n);
          // Untriggered, the gain at 1,000 bps is kept with 3 more bits.
          const investorGets = triggered
            ? (max * (((capital + kept - (asked * fill) / one) * one) / capital)) / one
            : max + (max * (((kept << 3n) * one) / capital)) / (one << 3n);

          const held = await contractBalance(harness, token, owner);
          assert.equal(held, capital + premiums);
          let total = 0n;
          for (const [i, user] of signers.entries()) {
            const payout = await collectChecked(1n, user);
            assert.equal(payout, i < buyerCount ? buyerGets : investorGets, `participant ${String(i)}`);
            total += payout;
          }
          assert.ok(total <= held);
          assert.equal(await contractBalance(harness, token, owner), held - total);
        });
      }
    }
  });

  void describe('settle', () => {
    void it('reverts for an active round until expiry, then anyone can call it', async () => {
      await fill();
      await closeAndFinish(cover, 0n);
      await setNextBlockTime(expiry - 1);
      await viem.assertions.revertWithCustomError(cover.write.settle([0n]), cover, 'TooEarly');

      await setNextBlockTime(expiry);
      await viem.assertions.emitWithArgs(cover.write.settle([0n], { account: outsider }), cover, 'PhaseChanged', [
        0n,
        SETTLED,
      ]);
      assert.equal(await phase(), SETTLED);
      await viem.assertions.revertWithCustomError(cover.write.settle([0n]), cover, 'WrongPhase');
    });

    void it('works for a triggered round before expiry, once', async () => {
      await fill();
      await closeAndFinish(cover, 0n);
      await triggerRounds(cover, feed, [0n]);
      await cover.write.settle([0n], { account: outsider });

      assert.equal(await phase(), SETTLED);
      await viem.assertions.revertWithCustomError(cover.write.settle([0n]), cover, 'WrongPhase');
    });

    void it('reverts for a joining, closing or cancelled round, even after expiry', async () => {
      await increaseTime(3 * 3600);
      await viem.assertions.revertWithCustomError(cover.write.settle([0n]), cover, 'WrongPhase');
      await cover.write.closeJoining([0n]);
      await viem.assertions.revertWithCustomError(cover.write.settle([0n]), cover, 'WrongPhase');
      await finishClosing(cover, 0n);
      assert.equal(await phase(), CANCELLED);
      await viem.assertions.revertWithCustomError(cover.write.settle([0n]), cover, 'WrongPhase');
    });
  });

  void describe('collect', () => {
    const attempt = (user: Address) => cover.write.collect([0n], { account: user });

    void it('reverts until the round is settled or cancelled', async () => {
      await fill();
      await viem.assertions.revertWithCustomError(attempt(buyers[0]), cover, 'WrongPhase');
      await increaseTime(3600);
      await cover.write.closeJoining([0n]);
      await viem.assertions.revertWithCustomError(attempt(buyers[0]), cover, 'WrongPhase');
      await finishClosing(cover, 0n);
      await viem.assertions.revertWithCustomError(attempt(buyers[0]), cover, 'WrongPhase');
      await triggerRounds(cover, feed, [0n]);
      await viem.assertions.revertWithCustomError(attempt(buyers[0]), cover, 'WrongPhase');
    });

    for (const settled of [true, false]) {
      void it(`pays once per address in a ${settled ? 'settled' : 'cancelled'} round`, async () => {
        await fill(0n, [500n, 300n, 200n], settled ? [5_000n, 3_000n, 2_000n] : []);
        if (settled) await settle(0n, false);
        else await closeAndFinish(cover, 0n);

        await viem.assertions.emitWithArgs(attempt(buyers[0]), cover, 'Collected', [
          0n,
          (address: string) => address.toLowerCase() === buyers[0].toLowerCase(),
        ]);
        const [, , , , collected] = await cover.read.getPosition([0n, buyers[0]]);
        assert.equal(collected, true);
        await viem.assertions.revertWithCustomError(attempt(buyers[0]), cover, 'AlreadyCollected');
        await viem.assertions.revertWithCustomError(attempt(outsider), cover, 'NotJoined');
      });
    }

    for (const outcome of ['triggered', 'not triggered', 'cancelled'] as const) {
      void it(`leaves the same public trace for a buyer and an investor when ${outcome}`, async () => {
        const cancelled = outcome === 'cancelled';
        await fill(0n, [10_000n, 6_000n, 4_000n], cancelled ? [5_000n, 3_000n] : [5_000n, 3_000n, 2_000n]);
        if (cancelled) await closeAndFinish(cover, 0n);
        else await settle(0n, outcome === 'triggered');

        async function trace(user: Address) {
          const hash = await attempt(user);
          const receipt = await publicClient.waitForTransactionReceipt({ hash });
          return {
            hash,
            gas: Number(receipt.gasUsed),
            seen: {
              logs: receipt.logs.map((log) => [log.address, log.topics.length, log.topics[0]]),
              hcu: await transactionHCU(hash),
              execution: await ownExecution(hash),
            },
          };
        }
        const buyer = await trace(buyers[0]);
        const investor = await trace(investors[0]);

        assert.ok(buyer.seen.execution.some((step) => step.includes('SSTORE')));
        assert.deepEqual(investor.seen, buyer.seen);
        // In a settled round one side's payout has more parts that are zero, which the mock stores
        // more cheaply. Cancelled, both get back a nonzero amount and gas is compared as it is.
        const mockOnly = cancelled ? 0 : await plaintextStorageGap(buyer.hash, investor.hash, token.address);
        const difference = investor.gas - buyer.gas - mockOnly;
        assert.ok(Math.abs(difference) / buyer.gas < 0.01, `gas ${String(buyer.gas)}, ${String(investor.gas)}`);
      });
    }

    void it('blocks the token from re-entering', async () => {
      const reentrant = await viem.deployContract('ReentrantPayoutToken');
      const target = await viem.deployContract('QuietCover', [reentrant.address]);
      await target.write.createRound([await roundTerms(feed.address)]);
      await fund(await viem.getContractAt('TestConfidentialToken', reentrant.address), target, buyers[0], FUNDS);
      await join(target, 0n, buyers[0], true, UNIT);
      await increaseTime(2 * WEEK);
      await target.write.cancelStuck([0n]);

      await viem.assertions.revertWithCustomError(
        target.write.collect([0n], { account: buyers[0] }),
        target,
        'ReentrancyGuardReentrantCall',
      );
    });
  });

  void describe('privacy', () => {
    void it('keeps the totals and the payout rate unreadable after settling and collecting', async () => {
      await fill(0n, [10_000n, 6_000n, 4_000n]);
      await settle(0n, true);
      await collect(cover, 0n, buyers[0]);
      await collect(cover, 0n, investors[0]);

      const handles: Hex[] = [
        ...(await harness.read.getTotals([0n])),
        ...(await harness.read.getClosing([0n])),
        await harness.read.getPayRate([0n]),
      ];
      await assertUnreadable(handles, cover.address, [owner, outsider, buyers[0], investors[0]]);
    });

    void it('lets only the collector read their payout', async () => {
      await fill();
      await settle(0n, true);
      await collect(cover, 0n, buyers[0]);
      await collect(cover, 0n, investors[0]);

      for (const user of [buyers[0], investors[0]]) {
        const handle = await cover.read.lastPayout([0n, user]);
        const others = [owner, outsider, ...everyone].filter((other) => other !== user);
        await assertUnreadable([handle], cover.address, others);
        await assert.rejects(decrypt64(handle, token.address, owner), /not authorized|not allowed/i);
      }
      assert.equal(await cover.read.lastPayout([0n, buyers[1]]), zeroHash);
    });
  });

  void it('reverts for a round that does not exist', async () => {
    const calls = [
      () => cover.write.settle([1n]),
      () => cover.write.collect([1n]),
      () => cover.read.lastPayout([1n, owner]),
    ];
    for (const call of calls) await viem.assertions.revertWithCustomError(call(), cover, 'UnknownRound');
  });

  for (const triggered of [true, false]) {
    void it(`stays within the per-transaction HCU limits, triggered = ${String(triggered)}`, async (t) => {
      await fill(0n, [10_000n, 6_000n, 4_000n]);
      await closeAndFinish(cover, 0n);
      if (triggered) await triggerRounds(cover, feed, [0n]);
      else await increaseTime(3600);
      const hashes: [string, Hex][] = [['settle', await cover.write.settle([0n])]];
      hashes.push(['collect', await cover.write.collect([0n], { account: buyers[0] })]);

      for (const [name, hash] of hashes) {
        const { total, depth } = await transactionHCU(hash);
        const { gasUsed } = await publicClient.waitForTransactionReceipt({ hash });
        t.diagnostic(`${name} HCU total ${String(total)}, depth ${String(depth)}, mock gas ${String(gasUsed)}`);
        assert.ok(total > 0 && total < 20_000_000);
        assert.ok(depth > 0 && depth < 5_000_000);
      }
    });
  }
});
