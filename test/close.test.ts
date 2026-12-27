import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { zeroHash, type Address, type Hex } from 'viem';

import {
  assertUnreadable,
  chainTime,
  decrypt64,
  decryptEnough,
  decryptFilledCover,
  decryptPosition,
  deployCover,
  finishClosing,
  fund,
  increaseTime,
  join,
  ownExecution,
  roundTerms,
  setNextBlockTime,
  transactionHCU,
  UNIT,
  viem,
  type Cover,
  type Token,
} from './helpers.js';

const [JOINING, CLOSING, ACTIVE, TRIGGERED, CANCELLED, SETTLED] = [0, 1, 2, 3, 4, 5];
const FULL_FILL = 1n << 14n;
const WEEK = 7 * 24 * 3600;
/** The timer of `roundTerms`. */
const LOW_FOR = 600;
const FUNDS = 100_000n * UNIT;
// The KMS verifier's KMSInvalidSigner(address) and EmptyDecryptionProof().
const WRONG_SIGNATURE = /0x6475522d/;
const EMPTY_PROOF = /0xfb6ee246/;
// A damaged signature recovers to a stranger, or to nobody: ECDSAInvalidSignature().
const BAD_SIGNATURE = /0x6475522d|0xf645eedf/;

/** Cover each buyer asks for, or capital each investor gives, in whole units. */
type Amounts = readonly bigint[];

void describe('QuietCover closing', async function () {
  const wallets = await viem.getWalletClients();
  const [owner, outsider, ...users] = wallets.map((w) => w.account.address);
  const buyers = users.slice(0, 4);
  const investors = users.slice(4, 8);
  const publicClient = await viem.getPublicClient();

  let token: Token;
  let cover: Cover;
  let harness: Awaited<ReturnType<typeof deployHarness>>;
  let source: Address;
  let cutoff: number;
  let expiry: number;

  const deployHarness = () => viem.deployContract('QuietCoverHarness', [token.address]);

  async function createRound(closeWhenFull = false) {
    const terms = { ...(await roundTerms(source)), maxParticipants: 8, closeWhenFull };
    ({ cutoff, expiry } = terms);
    await cover.write.createRound([terms]);
  }

  beforeEach(async () => {
    const deployed = await deployCover();
    token = deployed.token;
    source = deployed.feed.address;
    harness = await deployHarness();
    cover = await viem.getContractAt('QuietCover', harness.address);
    await createRound();
  });

  async function enter(id: bigint, user: Address, isBuyer: boolean, amount: bigint) {
    await fund(token, cover, user, FUNDS);
    await join(cover, id, user, isBuyer, amount * UNIT);
  }

  async function fill(id: bigint, asked: Amounts, capital: Amounts) {
    for (const [i, amount] of asked.entries()) await enter(id, buyers[i], true, amount);
    for (const [i, amount] of capital.entries()) await enter(id, investors[i], false, amount);
  }

  async function close(id = 0n) {
    await increaseTime(3600);
    return cover.write.closeJoining([id]);
  }

  async function closeAndFinish(id = 0n) {
    await close(id);
    return finishClosing(cover, id);
  }

  async function phase(id = 0n): Promise<number> {
    const [, current] = await cover.read.getRound([id]);
    return current;
  }

  /** Every encrypted total, and `fill`, that exists so far. */
  async function secrets(id = 0n): Promise<Hex[]> {
    const handles = [...(await harness.read.getTotals([id])), ...(await harness.read.getClosing([id]))];
    return handles.filter((handle) => handle !== zeroHash);
  }

  async function closingValues(id = 0n) {
    await harness.write.revealTotals([id]);
    const values: (bigint | null)[] = [];
    for (const handle of await harness.read.getClosing([id])) {
      values.push(handle === zeroHash ? null : await decrypt64(handle, harness.address, owner));
    }
    const [fillShare, coverFilled, premiumsKept] = values;
    return { fill: fillShare, coverFilled, premiumsKept };
  }

  async function reveal(user: Address, id = 0n) {
    await cover.write.revealMyCover([id], { account: user });
    return decryptFilledCover(cover, id, user);
  }

  const enoughAsked = [500n, 300n, 200n];
  const enoughCapital = [5_000n, 3_000n, 2_000n];

  void describe('partial fill', () => {
    const cases: [string, Amounts, Amounts, bigint][] = [
      ['capital far above the cover asked', enoughAsked, enoughCapital, FULL_FILL],
      ['capital exactly twice the cover asked', [2_000n, 2_000n, 1_000n], enoughCapital, FULL_FILL],
      ['capital just under twice the cover asked', [2_000n, 2_000n, 1_001n], enoughCapital, FULL_FILL],
      ['cover asked equal to capital', [5_000n, 3_000n, 2_000n], enoughCapital, FULL_FILL],
      ['cover asked twice the capital', [10_000n, 6_000n, 4_000n], enoughCapital, FULL_FILL / 2n],
      ['cover asked three times the capital', [10_000n, 10_000n, 10_000n], enoughCapital, 5_461n],
    ];
    for (const [name, asked, capital, expected] of cases) {
      void it(`fills every buyer in the same proportion with ${name}`, async () => {
        await fill(0n, asked, capital);
        await closeAndFinish();

        assert.equal(await phase(), ACTIVE);
        const sum = (amounts: Amounts) => amounts.reduce((a, b) => a + b, 0n) * UNIT;
        // The premium is 2% of the cover, exact for these amounts.
        assert.deepEqual(await closingValues(), {
          fill: expected,
          coverFilled: (sum(asked) * expected) >> 14n,
          premiumsKept: (((sum(asked) * 200n) / 10_000n) * expected) >> 14n,
        });
        assert.ok((sum(asked) * expected) >> 14n <= sum(capital));
        for (const [i, amount] of asked.entries()) {
          assert.equal(await reveal(buyers[i]), (amount * UNIT * expected) >> 14n);
        }
      });
    }
  });

  void describe('partial fill at the edges', () => {
    /** Joins with an amount in the token's smallest unit, holding just enough to pay it. */
    async function enterExact(id: bigint, user: Address, isBuyer: boolean, amount: bigint) {
      await fund(token, cover, user, amount);
      await join(cover, id, user, isBuyer, amount);
    }

    void it('closes the largest pool without overflowing', async () => {
      const max = 2n ** 46n;
      await cover.write.createRound([{ ...(await roundTerms(source)), maxAmount: max, maxParticipants: 8 }]);
      for (const user of [...buyers, users[8]]) await enterExact(1n, user, true, max);
      for (const user of investors.slice(0, 3)) await enterExact(1n, user, false, max);
      await closeAndFinish(1n);

      assert.equal(await phase(1n), ACTIVE);
      // Cover asked is 5 x 2^46 and capital 3 x 2^46, together 2^49. The premium of each buyer is
      // 2% of 2^46, rounded up.
      const fillShare = (3n * FULL_FILL) / 5n;
      const premiums = 5n * ((max * 200n + 9_999n) / 10_000n);
      assert.deepEqual(await closingValues(1n), {
        fill: fillShare,
        coverFilled: (5n * max * fillShare) >> 14n,
        premiumsKept: (premiums * fillShare) >> 14n,
      });
      assert.equal(await reveal(buyers[0], 1n), (max * fillShare) >> 14n);
    });

    void it('fills just under everything when cover asked is just above capital', async () => {
      await fill(0n, [5_000n, 3_000n], enoughCapital);
      await enterExact(0n, buyers[2], true, 2_000n * UNIT + 1n);
      await closeAndFinish();

      assert.equal(await phase(), ACTIVE);
      assert.equal((await closingValues()).fill, FULL_FILL - 1n);
    });

    void it('fills nothing when cover asked is more than 16384 times capital', async () => {
      await cover.write.createRound([{ ...(await roundTerms(source)), minAmount: 100n }]);
      // Capital is 300 and cover asked 30,000,000,000, which is 10^8 times as much.
      for (const user of buyers.slice(0, 3)) await enterExact(1n, user, true, 10_000n * UNIT);
      for (const user of investors.slice(0, 3)) await enterExact(1n, user, false, 100n);
      await closeAndFinish(1n);

      assert.equal(await phase(1n), ACTIVE);
      assert.deepEqual(await closingValues(1n), { fill: 0n, coverFilled: 0n, premiumsKept: 0n });
    });
  });

  void describe('minimum participants', () => {
    void it('cancels with 2 paid buyers and 1 unfunded buyer, computing no filled totals', async () => {
      await fill(0n, [500n, 300n], enoughCapital);
      await fund(token, cover, buyers[2], 1n);
      await join(cover, 0n, buyers[2], true, 1_000n * UNIT);
      await close();
      const hash = await finishClosing(cover, 0n);

      assert.equal(await phase(), CANCELLED);
      const [, coverFilled, premiumsKept] = await harness.read.getClosing([0n]);
      assert.deepEqual([coverFilled, premiumsKept], [zeroHash, zeroHash]);
      assert.equal((await transactionHCU(hash)).total, 0);
    });

    void it('cancels with 3 buyers and only 2 paid investors', async () => {
      await fill(0n, enoughAsked, [5_000n, 3_000n]);
      await enter(0n, investors[2], false, 10_001n); // out of range, so nothing is paid
      await closeAndFinish();

      assert.equal(await phase(), CANCELLED);
    });

    // The result of the division is meaningless for the first two, and must be discarded.
    const empty: [string, Amounts, Amounts, bigint][] = [
      ['nobody joined', [], [], FULL_FILL],
      ['no cover was asked', [], enoughCapital, FULL_FILL],
      ['there is no capital', enoughAsked, [], 0n],
    ];
    for (const [name, asked, capital, expected] of empty) {
      void it(`cancels when ${name}`, async () => {
        await fill(0n, asked, capital);
        await closeAndFinish();

        assert.equal(await phase(), CANCELLED);
        assert.equal((await closingValues()).fill, expected);
      });
    }
  });

  void describe('closeJoining', () => {
    void it('reverts before the cutoff and works from the cutoff, for anyone', async () => {
      await setNextBlockTime(cutoff - 1);
      await viem.assertions.revertWithCustomError(cover.write.closeJoining([0n]), cover, 'TooEarly');
      assert.equal(await cover.read.enoughHandle([0n]), zeroHash);

      await setNextBlockTime(cutoff);
      await viem.assertions.emitWithArgs(cover.write.closeJoining([0n], { account: outsider }), cover, 'PhaseChanged', [
        0n,
        CLOSING,
      ]);
      assert.equal(await phase(), CLOSING);
    });

    void it('waits for the cutoff in a full round that does not close when full', async () => {
      await fill(0n, [500n, 300n, 200n, 100n], [5_000n, 3_000n, 2_000n, 1_000n]);
      const [terms, , participants] = await cover.read.getRound([0n]);
      assert.deepEqual([terms.closeWhenFull, participants], [false, terms.maxParticipants]);
      await setNextBlockTime(cutoff - 1);
      await viem.assertions.revertWithCustomError(cover.write.closeJoining([0n]), cover, 'TooEarly');

      await setNextBlockTime(cutoff);
      await cover.write.closeJoining([0n]);
      assert.equal(await phase(), CLOSING);
    });

    void it('works before the cutoff in a full round that closes when full, for anyone, not one short', async () => {
      await createRound(true);
      await fill(1n, [500n, 300n, 200n, 100n], [5_000n, 3_000n, 2_000n]);
      await viem.assertions.revertWithCustomError(cover.write.closeJoining([1n]), cover, 'TooEarly');

      await enter(1n, investors[3], false, 1_000n);
      await cover.write.closeJoining([1n], { account: outsider });
      assert.equal(await phase(1n), CLOSING);
      await finishClosing(cover, 1n);
      assert.equal(await phase(1n), ACTIVE);
      assert.ok((await chainTime()) < cutoff);
      await viem.assertions.revertWithCustomError(cover.write.closeJoining([1n]), cover, 'WrongPhase');
    });

    void it('works from the cutoff in a round that closes when full but never filled', async () => {
      await createRound(true);
      await setNextBlockTime(cutoff);
      await cover.write.closeJoining([1n]);

      assert.equal(await phase(1n), CLOSING);
    });

    void it('cancels a full round without enough of both sides, before the cutoff', async () => {
      await createRound(true);
      // Six ask for cover, and only two invest.
      for (const user of users.slice(0, 6)) await enter(1n, user, true, 100n);
      for (const user of users.slice(6, 8)) await enter(1n, user, false, 1_000n);
      await cover.write.closeJoining([1n]);
      await finishClosing(cover, 1n);

      assert.equal(await phase(1n), CANCELLED);
      assert.ok((await chainTime()) < cutoff);
    });

    void it('still works after expiry', async () => {
      await increaseTime(expiry - cutoff + 2 * WEEK);
      await cover.write.closeJoining([0n]);

      assert.equal(await phase(), CLOSING);
    });

    void it('reverts a second time, before and after finishing', async () => {
      await close();
      await viem.assertions.revertWithCustomError(cover.write.closeJoining([0n]), cover, 'WrongPhase');
      await finishClosing(cover, 0n);
      await viem.assertions.revertWithCustomError(cover.write.closeJoining([0n]), cover, 'WrongPhase');
    });

    void it('stops joining', async () => {
      await close();
      await fund(token, cover, buyers[0], FUNDS);

      await viem.assertions.revertWithCustomError(join(cover, 0n, buyers[0], true, UNIT), cover, 'JoiningClosed');
    });
  });

  void describe('finishClosing', () => {
    void it('reverts before closeJoining and after it has finished', async () => {
      await createRound();
      await close(1n);
      const { cleartexts, proof } = await decryptEnough(cover, 1n);

      await viem.assertions.revertWithCustomError(
        cover.write.finishClosing([0n, cleartexts, proof]),
        cover,
        'WrongPhase',
      );
      await cover.write.finishClosing([1n, cleartexts, proof]);
      await viem.assertions.revertWithCustomError(
        cover.write.finishClosing([1n, cleartexts, proof]),
        cover,
        'WrongPhase',
      );
    });

    void it('can be sent by anyone and announces the new phase', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await close();
      const { cleartexts, proof } = await decryptEnough(cover, 0n);

      await viem.assertions.emitWithArgs(
        cover.write.finishClosing([0n, cleartexts, proof], { account: outsider }),
        cover,
        'PhaseChanged',
        [0n, ACTIVE],
      );
    });

    void it('activates a round with enough of both sides while there is still time to trigger', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await close();
      await setNextBlockTime(expiry - LOW_FOR - 1);
      await finishClosing(cover, 0n);

      assert.equal(await phase(), ACTIVE);
    });

    void it('cancels it once the timer can no longer run, computing no filled totals', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await close();
      const { value, cleartexts, proof } = await decryptEnough(cover, 0n);
      assert.equal(value, true);
      await setNextBlockTime(expiry - LOW_FOR);
      const hash = await cover.write.finishClosing([0n, cleartexts, proof]);

      assert.equal(await phase(), CANCELLED);
      const [, coverFilled, premiumsKept] = await harness.read.getClosing([0n]);
      assert.deepEqual([coverFilled, premiumsKept], [zeroHash, zeroHash]);
      assert.equal((await transactionHCU(hash)).total, 0);
    });

    void it('still verifies the proof after expiry', async () => {
      await close();
      const { cleartexts } = await decryptEnough(cover, 0n);
      await increaseTime(2 * WEEK);

      await assert.rejects(cover.write.finishClosing([0n, cleartexts, '0x']), EMPTY_PROOF);
      assert.equal(await phase(), CLOSING);
    });

    void it('rejects a changed answer and a changed proof', async () => {
      await close(); // nobody joined, so the true answer is no
      const { value, cleartexts, proof } = await decryptEnough(cover, 0n);
      assert.equal(value, false);
      const yes = `0x${'1'.padStart(64, '0')}` as const;
      // The second byte is the first byte of the first signature.
      const forged = `${proof.slice(0, 4)}${proof[4] === '0' ? '1' : '0'}${proof.slice(5)}` as Hex;

      await assert.rejects(cover.write.finishClosing([0n, yes, proof]), WRONG_SIGNATURE);
      await assert.rejects(cover.write.finishClosing([0n, cleartexts, forged]), BAD_SIGNATURE);
      await assert.rejects(cover.write.finishClosing([0n, cleartexts, '0x']), EMPTY_PROOF);
      assert.equal(await phase(), CLOSING);
    });

    void it("rejects another round's proof", async () => {
      await createRound();
      await fill(0n, enoughAsked, enoughCapital);
      await close(0n);
      await close(1n);
      const full = await decryptEnough(cover, 0n);
      const emptyRound = await decryptEnough(cover, 1n);
      assert.deepEqual([full.value, emptyRound.value], [true, false]);

      await assert.rejects(cover.write.finishClosing([1n, full.cleartexts, full.proof]), WRONG_SIGNATURE);
      await assert.rejects(cover.write.finishClosing([0n, emptyRound.cleartexts, emptyRound.proof]), WRONG_SIGNATURE);
      assert.deepEqual([await phase(0n), await phase(1n)], [CLOSING, CLOSING]);
    });
  });

  void describe('cancelStuck', () => {
    for (const [name, closed] of [
      ['joining', false],
      ['closing', true],
    ] as const) {
      void it(`cancels a round stuck in ${name}, only from 7 days after expiry, for anyone`, async () => {
        if (closed) await close();
        await setNextBlockTime(expiry + WEEK - 1);
        await viem.assertions.revertWithCustomError(cover.write.cancelStuck([0n]), cover, 'TooEarly');

        await setNextBlockTime(expiry + WEEK);
        await viem.assertions.emitWithArgs(
          cover.write.cancelStuck([0n], { account: outsider }),
          cover,
          'PhaseChanged',
          [0n, CANCELLED],
        );
        assert.equal(await phase(), CANCELLED);
        await viem.assertions.revertWithCustomError(cover.write.closeJoining([0n]), cover, 'WrongPhase');
      });
    }

    void it('stops a late finishClosing', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await close();
      const { cleartexts, proof } = await decryptEnough(cover, 0n);
      await increaseTime(2 * WEEK);
      await cover.write.cancelStuck([0n]);

      await viem.assertions.revertWithCustomError(
        cover.write.finishClosing([0n, cleartexts, proof]),
        cover,
        'WrongPhase',
      );
    });

    void it('reverts for a triggered or a settled round', async () => {
      await increaseTime(2 * WEEK);

      for (const later of [TRIGGERED, SETTLED]) {
        await harness.write.setPhase([0n, later]);
        await viem.assertions.revertWithCustomError(cover.write.cancelStuck([0n]), cover, 'WrongPhase');
      }
    });

    void it('reverts for an active or a cancelled round', async () => {
      await createRound();
      await fill(0n, enoughAsked, enoughCapital);
      await closeAndFinish(0n);
      await closeAndFinish(1n);
      await increaseTime(2 * WEEK);

      for (const id of [0n, 1n]) {
        await viem.assertions.revertWithCustomError(cover.write.cancelStuck([id]), cover, 'WrongPhase');
      }
    });
  });

  void describe('revealMyCover', () => {
    void it('reverts until the round is active', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      const attempt = () => cover.write.revealMyCover([0n], { account: buyers[0] });

      assert.equal(await phase(), JOINING);
      await viem.assertions.revertWithCustomError(attempt(), cover, 'WrongPhase');
      await close();
      await viem.assertions.revertWithCustomError(attempt(), cover, 'WrongPhase');
    });

    void it('still works once the round is triggered or settled', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await closeAndFinish();

      for (const [i, later] of [TRIGGERED, SETTLED].entries()) {
        await harness.write.setPhase([0n, later]);
        assert.equal(await reveal(buyers[i]), enoughAsked[i] * UNIT);
      }
    });

    void it('reverts for a cancelled round', async () => {
      await fill(0n, [500n], []);
      await closeAndFinish();

      await viem.assertions.revertWithCustomError(
        cover.write.revealMyCover([0n], { account: buyers[0] }),
        cover,
        'WrongPhase',
      );
    });

    void it('reverts without a position', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await closeAndFinish();

      await viem.assertions.revertWithCustomError(
        cover.write.revealMyCover([0n], { account: outsider }),
        cover,
        'NotJoined',
      );
    });

    void it('gives an investor and an unpaid participant zero', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await fund(token, cover, buyers[3], 1n);
      await join(cover, 0n, buyers[3], true, 1_000n * UNIT);
      await closeAndFinish();

      assert.equal(await reveal(investors[0]), 0n);
      assert.equal(await reveal(buyers[3]), 0n);
    });

    void it('lets only the caller read the result, and is harmless when repeated', async () => {
      await fill(0n, [10_000n, 6_000n, 4_000n], enoughCapital);
      await closeAndFinish();
      const position = await decryptPosition(cover, 0n, buyers[0]);

      assert.equal(await reveal(buyers[0]), 5_000n * UNIT);
      assert.equal(await reveal(buyers[0]), 5_000n * UNIT);
      assert.deepEqual(await decryptPosition(cover, 0n, buyers[0]), position);
      const handle = await cover.read.filledCover([0n, buyers[0]]);
      await assertUnreadable([handle], cover.address, [owner, outsider, buyers[1], investors[0]]);
      assert.equal(await cover.read.filledCover([0n, buyers[1]]), zeroHash);
    });

    void it('leaves the same public trace for a buyer and an investor', async () => {
      await fill(0n, enoughAsked, enoughCapital);
      await closeAndFinish();

      async function trace(user: Address) {
        const hash = await cover.write.revealMyCover([0n], { account: user });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        return { logs: receipt.logs.length, hcu: await transactionHCU(hash), execution: await ownExecution(hash) };
      }
      assert.deepEqual(await trace(investors[0]), await trace(buyers[0]));
    });
  });

  void describe('privacy', () => {
    void it('keeps every total and the fill unreadable after closing and after finishing', async () => {
      await fill(0n, [10_000n, 6_000n, 4_000n], enoughCapital);
      const readers = [owner, outsider, buyers[0], investors[0]];
      await close();

      const closing = await secrets();
      assert.equal(closing.length, 6);
      await assertUnreadable(closing, harness.address, readers);

      await finishClosing(cover, 0n);
      const finished = await secrets();
      assert.equal(finished.length, 8);
      await assertUnreadable(finished, harness.address, readers);
    });
  });

  void it('reverts for a round that does not exist', async () => {
    const calls = [
      () => cover.write.closeJoining([1n]),
      () => cover.write.finishClosing([1n, '0x', '0x']),
      () => cover.write.cancelStuck([1n]),
      () => cover.write.revealMyCover([1n]),
      () => cover.read.enoughHandle([1n]),
      () => cover.read.filledCover([1n, owner]),
    ];
    for (const call of calls) await viem.assertions.revertWithCustomError(call(), cover, 'UnknownRound');
  });

  void it('stays within the per-transaction HCU limits', async (t) => {
    await fill(0n, [10_000n, 6_000n, 4_000n], enoughCapital);
    const hashes: [string, Hex][] = [['closeJoining', await close()]];
    hashes.push(['finishClosing', await finishClosing(cover, 0n)]);
    hashes.push(['revealMyCover', await cover.write.revealMyCover([0n], { account: buyers[0] })]);

    for (const [name, hash] of hashes) {
      const { total, depth } = await transactionHCU(hash);
      t.diagnostic(`${name} HCU total ${String(total)}, depth ${String(depth)}`);
      assert.ok(total > 0 && total < 20_000_000);
      assert.ok(depth > 0 && depth < 5_000_000);
    }
  });
});
