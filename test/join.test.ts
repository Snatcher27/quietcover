import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { zeroAddress, zeroHash } from 'viem';

import {
  assertUnreadable,
  chainTime,
  collect,
  decrypt64,
  decryptPosition,
  deployCover,
  encryptJoin,
  finishClosing,
  fund,
  increaseTime,
  join,
  ownExecution,
  roundTerms,
  setNextBlockTime,
  tokenBalance,
  transactionHCU,
  UNIT,
  viem,
  type Cover,
  type Token,
} from './helpers.js';

const FUNDS = 20_000n * UNIT;

void describe('QuietCover rounds and joining', async function () {
  const wallets = await viem.getWalletClients();
  const [owner, alice, bob, carol, ...others] = wallets.map((w) => w.account.address);
  const publicClient = await viem.getPublicClient();

  let token: Token;
  let cover: Cover;
  let source: `0x${string}`;

  beforeEach(async () => {
    const deployed = await deployCover();
    ({ token, cover } = deployed);
    source = deployed.feed.address;
    await cover.write.createRound([await roundTerms(source)]);
  });

  async function funded(...users: `0x${string}`[]) {
    for (const user of users) await fund(token, cover, user, FUNDS);
  }

  const nothing = { paid: 0n, cover: 0n, deposit: 0n };

  void describe('join', () => {
    void it('charges a buyer the premium and records the cover', async () => {
      await funded(alice);
      await join(cover, 0n, alice, true, 1_000n * UNIT);

      assert.deepEqual(await decryptPosition(cover, 0n, alice), {
        paid: 20n * UNIT,
        cover: 1_000n * UNIT,
        deposit: 0n,
      });
      assert.equal(await tokenBalance(token, alice), FUNDS - 20n * UNIT);
      const [, , , joined, collected] = await cover.read.getPosition([0n, alice]);
      assert.equal(joined, true);
      assert.equal(collected, false);
      const [, , participants] = await cover.read.getRound([0n]);
      assert.equal(participants, 1);
    });

    void it('takes the whole amount from an investor and records the deposit', async () => {
      await funded(alice);
      await join(cover, 0n, alice, false, 10_000n * UNIT);

      assert.deepEqual(await decryptPosition(cover, 0n, alice), {
        paid: 10_000n * UNIT,
        cover: 0n,
        deposit: 10_000n * UNIT,
      });
      assert.equal(await tokenBalance(token, alice), FUNDS - 10_000n * UNIT);
    });

    void it('charges the right premium at the largest amount and rate', async () => {
      // 8 x 2^46 is exactly the largest allowed pool, 2^49.
      const maxAmount = 2n ** 46n;
      await cover.write.createRound([{ ...(await roundTerms(source)), maxAmount, maxParticipants: 8, rateBps: 1_000 }]);
      await fund(token, cover, alice, maxAmount);
      await join(cover, 1n, alice, true, maxAmount);

      // 10% of 70,368,744,177,664 rounded up.
      assert.deepEqual(await decryptPosition(cover, 1n, alice), {
        paid: 7_036_874_417_767n,
        cover: maxAmount,
        deposit: 0n,
      });
      assert.equal(await tokenBalance(token, alice), maxAmount - 7_036_874_417_767n);
    });

    void it('rounds the premium up', async () => {
      await funded(alice);
      await join(cover, 0n, alice, true, 1_000_001n);

      assert.equal((await decryptPosition(cover, 0n, alice)).paid, 20_001n);
    });

    void it('accepts exactly the minimum', async () => {
      await funded(alice);
      await join(cover, 0n, alice, false, UNIT);

      assert.deepEqual(await decryptPosition(cover, 0n, alice), { paid: UNIT, cover: 0n, deposit: UNIT });
    });

    for (const [name, amount] of [
      ['below the minimum', UNIT - 1n],
      ['above the maximum', 10_000n * UNIT + 1n],
      ['of 2^64 - 1', 2n ** 64n - 1n],
    ] as const) {
      for (const isBuyer of [true, false]) {
        void it(`charges nothing for an amount ${name}, isBuyer = ${String(isBuyer)}`, async () => {
          await funded(alice);
          await join(cover, 0n, alice, isBuyer, amount);

          assert.deepEqual(await decryptPosition(cover, 0n, alice), nothing);
          assert.equal(await tokenBalance(token, alice), FUNDS);
        });
      }
    }

    for (const isBuyer of [true, false]) {
      void it(`records nothing when the balance is too small, isBuyer = ${String(isBuyer)}`, async () => {
        await fund(token, cover, alice, 19n * UNIT);
        await join(cover, 0n, alice, isBuyer, 1_000n * UNIT);

        assert.deepEqual(await decryptPosition(cover, 0n, alice), nothing);
        assert.equal(await tokenBalance(token, alice), 19n * UNIT);
      });
    }

    void it('adds only paid positions to the encrypted totals', async () => {
      const harness = await viem.deployContract('QuietCoverHarness', [token.address]);
      cover = await viem.getContractAt('QuietCover', harness.address);
      await cover.write.createRound([await roundTerms(source)]);
      await funded(alice, bob, carol);
      const [poor] = others;
      await fund(token, cover, poor, UNIT);

      await join(cover, 0n, alice, true, 1_000n * UNIT);
      await join(cover, 0n, bob, false, 5_000n * UNIT);
      await join(cover, 0n, carol, true, 10_001n * UNIT); // out of range
      await join(cover, 0n, poor, false, 500n * UNIT); // cannot pay

      await harness.write.revealTotals([0n]);
      const totals = await harness.read.getTotals([0n]);
      const decrypted: bigint[] = [];
      for (const handle of totals) decrypted.push(await decrypt64(handle, harness.address, owner));
      const [capital, coverAsked, premiums, buyers, investors] = decrypted;
      assert.deepEqual(
        { capital, coverAsked, premiums, buyers, investors },
        { capital: 5_000n * UNIT, coverAsked: 1_000n * UNIT, premiums: 20n * UNIT, buyers: 1n, investors: 1n },
      );
    });

    void it('reverts on a second join', async () => {
      await funded(alice);
      await join(cover, 0n, alice, true, UNIT);

      await viem.assertions.revertWithCustomError(join(cover, 0n, alice, false, UNIT), cover, 'AlreadyJoined');
    });

    void it('reverts after the cutoff', async () => {
      await funded(alice);
      await increaseTime(3600);

      await viem.assertions.revertWithCustomError(join(cover, 0n, alice, true, UNIT), cover, 'JoiningClosed');
    });

    void it('reverts when the round is full', async () => {
      const users = [alice, bob, carol, ...others].slice(0, 7);
      await funded(...users);
      for (const user of users.slice(0, 6)) await join(cover, 0n, user, true, UNIT);

      await viem.assertions.revertWithCustomError(join(cover, 0n, users[6], true, UNIT), cover, 'RoundFull');
    });

    void it('reverts without operator approval', async () => {
      await token.write.mint([alice, FUNDS]);

      await viem.assertions.revertWithCustomError(
        join(cover, 0n, alice, true, UNIT),
        token,
        'ERC7984UnauthorizedSpender',
      );
    });

    void it('reverts for a round that does not exist', async () => {
      await funded(alice);

      await viem.assertions.revertWithCustomError(join(cover, 1n, alice, true, UNIT), cover, 'UnknownRound');
      await viem.assertions.revertWithCustomError(cover.read.getRound([1n]), cover, 'UnknownRound');
      await viem.assertions.revertWithCustomError(cover.read.getPosition([1n, alice]), cover, 'UnknownRound');
    });

    void it("rejects another user's encrypted input", async () => {
      await funded(alice, bob);
      const input = await encryptJoin(cover.address, alice, true, UNIT);

      // 0xbf18af43 is the input verifier's InvalidSigner(address).
      await assert.rejects(
        cover.write.join([0n, input.side, input.amount, input.proof], { account: bob }),
        /0xbf18af43/,
      );
    });

    void it("refuses, without a proof, another user's encrypted input or position", async () => {
      await funded(alice, bob);
      const input = await encryptJoin(cover.address, alice, true, UNIT);
      await join(cover, 0n, alice, true, UNIT);
      const [paid] = await cover.read.getPosition([0n, alice]);

      for (const [side, amount] of [
        [input.side, input.amount],
        [zeroHash, paid],
      ] as const) {
        await assert.rejects(
          cover.write.join([0n, side, amount, '0x'], { account: bob }),
          /SenderNotAllowedToUseHandle/,
        );
      }
      const [, , participants] = await cover.read.getRound([0n]);
      assert.equal(participants, 1);
    });

    void it('takes empty inputs without a proof as a join that pays nothing', async () => {
      await funded(alice, bob);
      await join(cover, 0n, alice, true, 1_000n * UNIT);
      const before = await decryptPosition(cover, 0n, alice);
      await cover.write.join([0n, zeroHash, zeroHash, '0x'], { account: bob });

      assert.deepEqual(await decryptPosition(cover, 0n, bob), nothing);
      assert.equal(await tokenBalance(token, bob), FUNDS);
      assert.deepEqual(await decryptPosition(cover, 0n, alice), before);
    });

    void it('blocks the token from re-entering', async () => {
      const reentrant = await viem.deployContract('ReentrantToken');
      const target = await viem.deployContract('QuietCover', [reentrant.address]);
      await target.write.createRound([await roundTerms(source)]);
      await fund(await viem.getContractAt('TestConfidentialToken', reentrant.address), target, alice, FUNDS);

      await viem.assertions.revertWithCustomError(
        join(target, 0n, alice, true, UNIT),
        target,
        'ReentrancyGuardReentrantCall',
      );
    });

    void it('blocks the token from closing joining before the last position is counted', async () => {
      const reentrant = await viem.deployContract('ReentrantClosingToken');
      const target = await viem.deployContract('QuietCover', [reentrant.address]);
      await target.write.createRound([{ ...(await roundTerms(source)), closeWhenFull: true }]);
      const users = [alice, bob, carol, ...others].slice(0, 6);
      for (const [i, user] of users.slice(0, 5).entries()) await join(target, 0n, user, i < 3, UNIT);

      await viem.assertions.revertWithCustomError(
        join(target, 0n, users[5], false, UNIT),
        target,
        'ReentrancyGuardReentrantCall',
      );
    });

    void it('leaves the same public trace for a buyer, an investor and a failed payment', async () => {
      const [dave] = others;
      await funded(alice, bob, carol);
      await fund(token, cover, dave, 1n);
      // The first join of a round also pays for fresh storage slots, so it is not compared.
      await join(cover, 0n, alice, true, UNIT);

      async function trace(user: `0x${string}`, isBuyer: boolean) {
        const hash = await join(cover, 0n, user, isBuyer, 1_000n * UNIT);
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        return {
          gas: Number(receipt.gasUsed),
          logs: receipt.logs.map((log) => [log.address, log.topics.length, log.topics[0]]),
          hcu: await transactionHCU(hash),
          execution: await ownExecution(hash),
        };
      }
      const buyer = await trace(bob, true);
      const investor = await trace(carol, false);
      const unpaid = await trace(dave, false);

      assert.ok(buyer.execution.some((step) => step.includes('SSTORE')));
      for (const other of [investor, unpaid]) {
        assert.deepEqual(other.logs, buyer.logs);
        assert.deepEqual(other.hcu, buyer.hcu);
        assert.deepEqual(other.execution, buyer.execution);
      }
      // Total gas is compared for the two paid joins only. The local mock stores every plaintext
      // on-chain, where a zero is cheaper to store, so an unpaid join costs it less.
      assert.ok(Math.abs(investor.gas - buyer.gas) / buyer.gas < 0.01, `gas ${String(investor.gas)}`);
    });

    void it('costs the first to join a round the same extra gas whether they buy or invest', async () => {
      const amount = 1_000n * UNIT;
      const second = others[0];
      await funded(alice, bob, second);
      // The very first join also creates the contract's token balance, so it is not compared.
      await join(cover, 0n, alice, true, amount);

      async function joined(id: bigint, user: `0x${string}`, isBuyer: boolean) {
        const hash = await join(cover, id, user, isBuyer, amount);
        const { gasUsed } = await publicClient.waitForTransactionReceipt({ hash });
        return { gas: Number(gasUsed), execution: await ownExecution(hash) };
      }
      /** The first join of a new round, and which of its own instructions cost more than in the second. */
      async function first(id: bigint, isBuyer: boolean) {
        await cover.write.createRound([await roundTerms(source)]);
        const join1 = await joined(id, bob, isBuyer);
        const join2 = await joined(id, second, isBuyer);
        assert.equal(join2.execution.length, join1.execution.length);
        const extra = join1.execution.flatMap((step, i) =>
          step === join2.execution[i] ? [] : [[step, join2.execution[i]].map((s) => s.replace(/^\d+ /, ''))],
        );
        return { ...join1, extra, added: join1.gas - join2.gas };
      }
      const buyer = await first(1n, true);
      const investor = await first(2n, false);

      // One write, to the slot with the round's count of participants, which was zero until then.
      assert.deepEqual(buyer.extra, [['SSTORE 20000', 'SSTORE 2900']]);
      assert.deepEqual(investor.extra, buyer.extra);
      assert.deepEqual(investor.execution, buyer.execution);
      // Total gas, as what being first adds on each side. The two first joins are not compared with
      // each other: the local mock stores every plaintext on-chain, where a zero is cheaper.
      const gap = Math.abs(buyer.added - investor.added);
      assert.ok(
        gap < 1_000,
        `being first adds ${String(buyer.added)} for a buyer, ${String(investor.added)} for an investor`,
      );
    });

    void it('emits Joined with the round and the joiner', async () => {
      await funded(alice);
      await viem.assertions.emitWithArgs(join(cover, 0n, alice, true, UNIT), cover, 'Joined', [
        0n,
        (address: string) => address.toLowerCase() === alice.toLowerCase(),
      ]);
    });

    void it('stays within the per-transaction HCU limits', async (t) => {
      await funded(alice);
      const { total, depth } = await transactionHCU(await join(cover, 0n, alice, true, 1_000n * UNIT));
      t.diagnostic(`join HCU total ${String(total)}, depth ${String(depth)}`);
      assert.ok(total > 0 && total < 20_000_000);
      assert.ok(depth > 0 && depth < 5_000_000);
    });
  });

  void describe('the join price', () => {
    const JOIN_PRICE = 99_000_000n;
    const PEG = 100_000_000n;

    /** A new round on `count` sources of any price, each at $1.00 and valid for 300 seconds. */
    async function pricedRound(count = 1) {
      const feeds = [await viem.deployContract('TestPriceSource')];
      while (feeds.length < count) feeds.push(await viem.deployContract('TestPriceSource'));
      const sources = feeds.map((feed) => feed.address);
      const id = await cover.read.roundCount();
      await cover.write.createRound([{ ...(await roundTerms(source)), sources, maxAges: sources.map(() => 300) }]);
      /** Publishes these prices, one for each source, now. */
      const publish = async (...prices: bigint[]) => {
        const now = BigInt(await chainTime());
        for (const [i, price] of prices.entries()) await feeds[i].write.set([price, now]);
      };
      await publish(...feeds.map(() => PEG));
      await funded(alice, bob);
      return { id, feeds, publish };
    }

    /** Checks that neither a buyer nor an investor can join, and that nothing changes. */
    async function assertRefused(id: bigint, error: 'InvalidPrice' | 'PriceTooLow' | 'StalePrice') {
      const before = await cover.read.getRound([id]);
      for (const isBuyer of [true, false]) {
        await viem.assertions.revertWithCustomError(join(cover, id, alice, isBuyer, UNIT), cover, error);
      }
      assert.deepEqual(await cover.read.getRound([id]), before);
      assert.equal((await cover.read.getPosition([id, alice]))[3], false);
    }

    // The trigger is 97,000,000.
    for (const [name, price] of [
      ['exactly at it', JOIN_PRICE],
      ['one step below it', JOIN_PRICE - 1n],
      ['between the trigger and it', 98_000_000n],
      ['at the trigger', 97_000_000n],
    ] as const) {
      void it(`refuses both sides at a price ${name}`, async () => {
        const { id, publish } = await pricedRound();
        await publish(price);

        await assertRefused(id, 'PriceTooLow');
      });
    }

    void it('lets both sides join one step above it', async () => {
      const { id, publish } = await pricedRound();
      await publish(JOIN_PRICE + 1n);
      await join(cover, id, alice, true, UNIT);
      await join(cover, id, bob, false, UNIT);

      assert.equal((await cover.read.getRound([id]))[2], 2);
    });

    void it('lets people join again once the price has recovered', async () => {
      const { id, publish } = await pricedRound();
      await publish(JOIN_PRICE);
      await assertRefused(id, 'PriceTooLow');
      await publish(PEG);
      await join(cover, id, alice, true, UNIT);

      assert.equal((await cover.read.getRound([id]))[2], 1);
    });

    void it('refuses a zero price, one without a time and one from the future', async () => {
      const { id, feeds } = await pricedRound();
      const now = BigInt(await chainTime());
      for (const [price, updatedAt] of [
        [0n, now],
        [PEG, 0n],
        [PEG, now + 1_000n],
      ] as const) {
        await feeds[0].write.set([price, updatedAt]);
        await assertRefused(id, 'InvalidPrice');
      }
    });

    void it('accepts a price exactly as old as allowed, and refuses one a second older', async () => {
      const { id, feeds } = await pricedRound();
      const time = (await chainTime()) + 100;
      await feeds[0].write.set([PEG, BigInt(time - 300)]);
      await setNextBlockTime(time);
      await join(cover, id, bob, true, UNIT);

      await setNextBlockTime(time + 1);
      await assertRefused(id, 'StalePrice');
    });

    for (const count of [2, 3]) {
      void it(`refuses as soon as any one of ${String(count)} sources is low, stale or invalid`, async () => {
        const { id, feeds, publish } = await pricedRound(count);
        for (let i = 0; i < count; i++) {
          await publish(...feeds.map((_, j) => (i === j ? JOIN_PRICE : PEG)));
          await assertRefused(id, 'PriceTooLow');
          await publish(...feeds.map((_, j) => (i === j ? 0n : PEG)));
          await assertRefused(id, 'InvalidPrice');
          await publish(...feeds.map(() => PEG));
          await feeds[i].write.set([PEG, BigInt((await chainTime()) - 1_000)]);
          await assertRefused(id, 'StalePrice');
        }
        await publish(...feeds.map(() => JOIN_PRICE + 1n));
        await join(cover, id, alice, true, UNIT);
      });
    }

    void it('keeps buyers out in the last seconds before cutoff once a depeg has begun', async () => {
      const { id, publish } = await pricedRound();
      const investors = others.slice(0, 3);
      const buyers = others.slice(3, 6);
      await funded(...investors, ...buyers);
      for (const user of investors) await join(cover, id, user, false, 10_000n * UNIT);
      const [{ cutoff }] = await cover.read.getRound([id]);
      await setNextBlockTime(cutoff - 10);
      await publish(PEG);
      await publish(90_000_000n);

      for (const [i, user] of buyers.entries()) {
        await setNextBlockTime(cutoff - 3 + i);
        await viem.assertions.revertWithCustomError(join(cover, id, user, true, 10_000n * UNIT), cover, 'PriceTooLow');
      }
      // Without buyers the round is cancelled, and each investor gets everything back.
      await setNextBlockTime(cutoff);
      await cover.write.closeJoining([id]);
      await finishClosing(cover, id);
      for (const user of investors) assert.equal((await collect(cover, id, user)).payout, 10_000n * UNIT);
    });
  });

  void describe('privacy', () => {
    void it('lets nobody but the participant decrypt a position', async () => {
      await funded(alice);
      await join(cover, 0n, alice, true, 1_000n * UNIT);
      const [paid, covered, deposit] = await cover.read.getPosition([0n, alice]);

      for (const handle of [paid, covered, deposit]) {
        assert.notEqual(handle, zeroHash);
        for (const outsider of [bob, owner]) {
          await assert.rejects(decrypt64(handle, cover.address, outsider), /not authorized|not allowed/i);
        }
      }
    });
  });

  void describe('privacy of the totals', () => {
    void it('lets neither the owner, a participant nor an outsider decrypt any total', async () => {
      const harness = await viem.deployContract('QuietCoverHarness', [token.address]);
      cover = await viem.getContractAt('QuietCover', harness.address);
      await cover.write.createRound([await roundTerms(source)]);
      await funded(alice, bob);
      await join(cover, 0n, alice, true, 1_000n * UNIT);
      await join(cover, 0n, bob, false, 5_000n * UNIT);

      const totals = await harness.read.getTotals([0n]);
      assert.equal(totals.length, 5);
      await assertUnreadable(totals, harness.address, [owner, alice, bob, carol]);
    });
  });

  void describe('createRound', () => {
    void it('stores the terms of a new round in the joining phase', async () => {
      const terms = await roundTerms(source);
      await cover.write.createRound([terms]);

      const [stored, phase, participants, lowSince, lastReading, triggered] = await cover.read.getRound([1n]);
      assert.deepEqual(
        { ...stored, sources: stored.sources.map((s) => s.toLowerCase()) },
        { ...terms, sources: terms.sources.map((s) => s.toLowerCase()) },
      );
      assert.deepEqual([phase, participants, lowSince, lastReading, triggered], [0, 0, 0, 0, false]);
      assert.equal(await cover.read.roundCount(), 2n);
    });

    void it('accepts 3 sources and a smallest premium of exactly one unit', async () => {
      const sources = [source];
      for (const label of ['second', 'third']) {
        sources.push((await viem.deployContract('DemoPriceFeed', [label])).address);
      }

      await cover.write.createRound([{ ...(await roundTerms(source)), minAmount: 50n, sources, maxAges: [1, 1, 1] }]);
    });

    void it('accepts a gap one second shorter than the timer', async () => {
      const terms = await roundTerms(source);

      await cover.write.createRound([{ ...terms, maxGap: terms.lowFor - 1 }]);
    });

    void it('accepts a timer that leaves exactly the closing time before expiry', async () => {
      const terms = await roundTerms(source);
      assert.equal(await cover.read.CLOSING_TIME(), 300n);

      await cover.write.createRound([{ ...terms, lowFor: terms.expiry - terms.cutoff - 300 }]);
    });

    void it('accepts a join price equal to the trigger', async () => {
      const terms = await roundTerms(source);

      await cover.write.createRound([{ ...terms, joinPrice8: terms.triggerPrice8 }]);
    });

    void it('accepts the largest allowed values', async () => {
      await cover.write.createRound([
        { ...(await roundTerms(source)), maxAmount: 2n ** 46n, maxParticipants: 8, rateBps: 1_000 },
      ]);
    });

    void it('reverts for anyone but the owner', async () => {
      await viem.assertions.revertWithCustomError(
        cover.write.createRound([await roundTerms(source)], { account: alice }),
        cover,
        'OwnableUnauthorizedAccount',
      );
    });

    type Terms = Awaited<ReturnType<typeof roundTerms>>;
    type ErrorName =
      | 'GapTooLong'
      | 'InvalidAmounts'
      | 'InvalidJoinPrice'
      | 'InvalidRate'
      | 'InvalidSchedule'
      | 'InvalidSources'
      | 'InvalidTrigger'
      | 'PoolTooLarge'
      | 'SourceHasNoCode'
      | 'TimerTooLong'
      | 'TooFewParticipants';
    const fourSources = others.slice(0, 4);
    const invalid: [string, (terms: Terms) => Partial<Terms>, ErrorName][] = [
      ['amounts could overflow', () => ({ maxAmount: 2n ** 46n + 1n, maxParticipants: 8 }), 'PoolTooLarge'],
      ['the rate is over 1,000 bps', () => ({ rateBps: 1_001 }), 'InvalidRate'],
      ['the rate is zero', () => ({ rateBps: 0 }), 'InvalidRate'],
      ['the minimum is zero', () => ({ minAmount: 0n }), 'InvalidAmounts'],
      ['the minimum is above the maximum', () => ({ minAmount: UNIT + 1n, maxAmount: UNIT }), 'InvalidAmounts'],
      // 2% of 49 units is less than one unit.
      ['the smallest premium is below one unit', () => ({ minAmount: 49n }), 'InvalidAmounts'],
      ['the trigger is zero', () => ({ triggerPrice8: 0n }), 'InvalidTrigger'],
      ['the join price is below the trigger', (t) => ({ joinPrice8: t.triggerPrice8 - 1n }), 'InvalidJoinPrice'],
      ['the price need not stay low for any time', () => ({ lowFor: 0 }), 'InvalidSchedule'],
      [
        'the timer leaves less than the closing time before expiry',
        (t) => ({ lowFor: t.expiry - t.cutoff - 299 }),
        'TimerTooLong',
      ],
      ['no gap between readings is allowed', () => ({ maxGap: 0 }), 'InvalidSchedule'],
      ['the gap allowed is as long as the timer', (t) => ({ maxGap: t.lowFor }), 'GapTooLong'],
      ['a source is not a contract', () => ({ sources: [alice] }), 'SourceHasNoCode'],
      ['there are fewer than 6 participants', () => ({ maxParticipants: 5 }), 'TooFewParticipants'],
      ['expiry is not after cutoff', (t) => ({ expiry: t.cutoff }), 'InvalidSchedule'],
      ['the cutoff has passed', () => ({ cutoff: 1 }), 'InvalidSchedule'],
      ['there are no sources', () => ({ sources: [], maxAges: [] }), 'InvalidSources'],
      ['a source has no age limit', () => ({ maxAges: [] }), 'InvalidSources'],
      ['there is an age limit without a source', (t) => ({ maxAges: [...t.maxAges, 300] }), 'InvalidSources'],
      ['an age limit is zero', () => ({ maxAges: [0] }), 'InvalidSources'],
      ['a source is the zero address', () => ({ sources: [zeroAddress] }), 'InvalidSources'],
      [
        'a source appears twice',
        (t) => ({ sources: [t.sources[0], t.sources[0]], maxAges: [300, 300] }),
        'InvalidSources',
      ],
      ['there are 4 sources', () => ({ sources: fourSources, maxAges: [300, 300, 300, 300] }), 'InvalidSources'],
    ];
    for (const [name, change, error] of invalid) {
      void it(`reverts when ${name}`, async () => {
        const terms = await roundTerms(source);

        await viem.assertions.revertWithCustomError(
          cover.write.createRound([{ ...terms, ...change(terms) }]),
          cover,
          error,
        );
      });
    }
  });

  void describe('DemoPriceFeed', () => {
    void it('reports the price its owner set, when it was set, and that it is a demo', async () => {
      const feed = await viem.deployContract('DemoPriceFeed', ['Demo USDT/USD']);
      assert.equal(await feed.read.label(), 'Demo USDT/USD');
      assert.equal(await feed.read.isDemo(), true);
      assert.deepEqual(await feed.read.read(), [0n, 0n]);

      const hash = await feed.write.setPrice([96_000_000n]);
      const { blockNumber } = await publicClient.waitForTransactionReceipt({ hash });
      const { timestamp } = await publicClient.getBlock({ blockNumber });
      assert.deepEqual(await feed.read.read(), [96_000_000n, timestamp]);

      await viem.assertions.revertWithCustomError(
        feed.write.setPrice([1n], { account: alice }),
        feed,
        'OwnableUnauthorizedAccount',
      );
    });
  });
});
