import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { Address } from 'viem';

import {
  chainTime,
  deployCover,
  finishClosing,
  fund,
  increaseTime,
  join,
  roundTerms,
  setNextBlockTime,
  UNIT,
  viem,
  type Cover,
  type Token,
} from './helpers.js';

const [ACTIVE, TRIGGERED] = [2, 3];
const TRIGGER = 95_000_000n;
const LOW = 94_000_000n;
const HIGH = 99_000_000n;
const LOW_FOR = 60;
const MAX_GAP = 30;
const MAX_AGE = 300;

void describe('QuietCover price trigger', async function () {
  const wallets = await viem.getWalletClients();
  const [, outsider, ...users] = wallets.map((w) => w.account.address);

  const deploySource = () => viem.deployContract('TestPriceSource');

  let token: Token;
  let cover: Cover;
  let source: Awaited<ReturnType<typeof deploySource>>;

  beforeEach(async () => {
    ({ token, cover } = await deployCover());
    source = await deploySource();
  });

  /** A round that expires two hours from now, joined by 3 buyers and 3 investors. */
  async function createRound(
    sources: Address[] = [source.address],
    maxAges: number[] = sources.map(() => MAX_AGE),
  ): Promise<bigint> {
    const id = await cover.read.roundCount();
    const terms = {
      ...(await roundTerms(sources[0])),
      triggerPrice8: TRIGGER,
      lowFor: LOW_FOR,
      maxGap: MAX_GAP,
      sources,
      maxAges,
    };
    await cover.write.createRound([terms]);
    for (const [i, user] of users.slice(0, 6).entries()) {
      await fund(token, cover, user, 1_000n * UNIT);
      await join(cover, id, user, i < 3, 100n * UNIT);
    }
    return id;
  }

  /** Closes a round and makes it active. */
  async function activate(id: bigint) {
    await increaseTime(3600);
    await cover.write.closeJoining([id]);
    await finishClosing(cover, id);
  }

  async function activeRound(sources?: Address[], maxAges?: number[]) {
    const id = await createRound(sources, maxAges);
    await activate(id);
    return id;
  }

  async function state(id: bigint) {
    const [terms, phase, , lowSince, lastReading, triggered] = await cover.read.getRound([id]);
    return { expiry: terms.expiry, phase, lowSince, lastReading, triggered };
  }

  const running = { phase: ACTIVE, triggered: false };

  /** Publishes `price` now and reads it at `time`. */
  async function observeAt(id: bigint, time: number, price: bigint) {
    await source.write.set([price, BigInt(await chainTime())]);
    await setNextBlockTime(time);
    await cover.write.observe([id], { account: outsider });
    const { phase, lowSince, lastReading, triggered } = await state(id);
    return { phase, lowSince, lastReading, triggered };
  }

  /** A time far enough ahead to publish a price before reading it. */
  const soon = async () => (await chainTime()) + 10;

  void describe('the trigger price', () => {
    void it('counts a price exactly at the trigger as low', async () => {
      const id = await activeRound();
      const t = await soon();

      assert.deepEqual(await observeAt(id, t, TRIGGER), { ...running, lowSince: t, lastReading: t });
    });

    void it('does not count a price one step above the trigger', async () => {
      const id = await activeRound();
      const t = await soon();

      assert.deepEqual(await observeAt(id, t, TRIGGER + 1n), { ...running, lowSince: 0, lastReading: t });
    });

    void it('announces each reading', async () => {
      const id = await activeRound();
      const t = await soon();
      await source.write.set([LOW, BigInt(t)]);
      await setNextBlockTime(t);
      await viem.assertions.emitWithArgs(cover.write.observe([id]), cover, 'Reading', [id, true, t]);

      await source.write.set([HIGH, BigInt(t)]);
      await viem.assertions.emitWithArgs(cover.write.observe([id]), cover, 'Reading', [id, false, 0]);
    });
  });

  void describe('the timer', () => {
    void it('triggers on the first low reading at or after the required time', async () => {
      const id = await activeRound();
      const t = await soon();
      for (const after of [0, 20, 40, 59]) {
        const result = await observeAt(id, t + after, LOW);
        assert.deepEqual(result, { ...running, lowSince: t, lastReading: t + after });
      }
      await setNextBlockTime(t + LOW_FOR);
      await viem.assertions.emitWithArgs(cover.write.observe([id]), cover, 'PhaseChanged', [id, TRIGGERED]);

      const { phase, lowSince, lastReading, triggered } = await state(id);
      assert.deepEqual(
        { phase, lowSince, lastReading, triggered },
        { phase: TRIGGERED, lowSince: t, lastReading: t + LOW_FOR, triggered: true },
      );
      await viem.assertions.revertWithCustomError(cover.write.observe([id]), cover, 'WrongPhase');
    });

    void it('restarts after a reading above the trigger', async () => {
      const id = await activeRound();
      const t = await soon();
      await observeAt(id, t, LOW);
      await observeAt(id, t + 20, LOW);
      assert.equal((await observeAt(id, t + 40, HIGH)).lowSince, 0);
      assert.equal((await observeAt(id, t + 60, LOW)).lowSince, t + 60);
      await observeAt(id, t + 80, LOW);
      await observeAt(id, t + 100, LOW);
      assert.equal((await observeAt(id, t + 119, LOW)).phase, ACTIVE);
      assert.equal((await observeAt(id, t + 121, LOW)).phase, TRIGGERED);
    });

    void it('allows a gap of exactly the maximum', async () => {
      const id = await activeRound();
      const t = await soon();
      await observeAt(id, t, LOW);
      assert.equal((await observeAt(id, t + MAX_GAP, LOW)).lowSince, t);
      assert.equal((await observeAt(id, t + 2 * MAX_GAP, LOW)).phase, TRIGGERED);
    });

    void it('restarts after a gap one second longer than the maximum, even past the required time', async () => {
      const id = await activeRound();
      const t = await soon();
      await observeAt(id, t, LOW);
      await observeAt(id, t + 30, LOW);
      const late = t + 30 + MAX_GAP + 1;

      assert.deepEqual(await observeAt(id, late, LOW), { ...running, lowSince: late, lastReading: late });
    });
  });

  void describe('several sources', () => {
    void it('are low only when every one is at or below the trigger', async () => {
      const other = await deploySource();
      const id = await activeRound([source.address, other.address]);
      const t = await soon();
      await other.write.set([HIGH, BigInt(t)]);
      assert.equal((await observeAt(id, t, LOW)).lowSince, 0);

      await other.write.set([LOW, BigInt(t)]);
      assert.equal((await observeAt(id, t + 10, HIGH)).lowSince, 0);
      assert.equal((await observeAt(id, t + 20, TRIGGER)).lowSince, t + 20);
    });

    void it('must all be fresh and valid, even when another is already above the trigger', async () => {
      const other = await deploySource();
      const id = await activeRound([source.address, other.address]);
      await source.write.set([HIGH, BigInt(await chainTime())]);

      await viem.assertions.revertWithCustomError(cover.write.observe([id]), cover, 'InvalidPrice');
    });
  });

  void describe('the age limit of each source', () => {
    /** An active round whose first source may be 100 seconds old and second 300. */
    async function twoLimits() {
      const other = await deploySource();
      const id = await activeRound([source.address, other.address], [100, 300]);
      const t = await soon();

      /** Reads at `t` both prices, each published that many seconds before. */
      async function observeAged(first: number, second: number) {
        await source.write.set([LOW, BigInt(t - first)]);
        await other.write.set([LOW, BigInt(t - second)]);
        await setNextBlockTime(t);
        return cover.write.observe([id]);
      }
      const rejects = (first: number, second: number, stale: Address) =>
        viem.assertions.revertWithCustomErrorWithArgs(observeAged(first, second), cover, 'StalePrice', [
          (address: string) => address.toLowerCase() === stale.toLowerCase(),
        ]);
      return { id, t, other: other.address, observeAged, rejects };
    }

    void it('accepts a second source older than the limit of the first', async () => {
      const { id, t, observeAged } = await twoLimits();
      await observeAged(100, 300);

      assert.equal((await state(id)).lowSince, t);
    });

    void it('rejects a second source older than its own limit', async () => {
      const { other, rejects } = await twoLimits();

      await rejects(0, 301, other);
    });

    void it('rejects a first source older than its own limit, whatever the second allows', async () => {
      const { rejects } = await twoLimits();

      await rejects(101, 0, source.address);
    });
  });

  void describe('bad prices', () => {
    /** An active round with a running timer. */
    async function timing() {
      const id = await activeRound();
      await observeAt(id, await soon(), LOW);
      return id;
    }

    async function assertRejected(
      id: bigint,
      price: bigint,
      updatedAt: number,
      error: 'InvalidPrice' | 'StalePrice',
      at?: number,
    ) {
      const before = await state(id);
      await source.write.set([price, BigInt(updatedAt)]);
      if (at !== undefined) await setNextBlockTime(at);
      await viem.assertions.revertWithCustomError(cover.write.observe([id]), cover, error);
      assert.deepEqual(await state(id), before);
    }

    void it('reverts for a zero price and changes nothing', async () => {
      const id = await timing();
      await assertRejected(id, 0n, await chainTime(), 'InvalidPrice');
    });

    void it('reverts for a price with no time and changes nothing', async () => {
      const id = await timing();
      await assertRejected(id, LOW, 0, 'InvalidPrice');
    });

    void it('accepts a price exactly as old as allowed, and rejects one a second older', async () => {
      const id = await timing();
      const published = await chainTime();
      await source.write.set([LOW, BigInt(published)]);
      await setNextBlockTime(published + MAX_AGE);
      await cover.write.observe([id]);

      await assertRejected(id, LOW, published + 10, 'StalePrice', published + 10 + MAX_AGE + 1);
    });

    void it('accepts a price up to 60 seconds ahead of the chain, and rejects one further ahead', async () => {
      const id = await timing();
      const t = await soon();
      await source.write.set([LOW, BigInt(t + 60)]);
      await setNextBlockTime(t);
      await cover.write.observe([id]);
      assert.equal((await state(id)).lastReading, t);

      await assertRejected(id, LOW, t + 10 + 61, 'InvalidPrice', t + 10);
    });
  });

  void describe('when observing is allowed', () => {
    void it('reverts before the round is active, and for an unknown round', async () => {
      const id = await createRound();
      await source.write.set([LOW, BigInt(await chainTime())]);

      await viem.assertions.revertWithCustomError(cover.write.observe([id]), cover, 'WrongPhase');
      await increaseTime(3600);
      await cover.write.closeJoining([id]);
      await viem.assertions.revertWithCustomError(cover.write.observe([id]), cover, 'WrongPhase');
      await viem.assertions.revertWithCustomError(cover.write.observe([id + 1n]), cover, 'UnknownRound');
    });

    void it('reverts for a cancelled round', async () => {
      await cover.write.createRound([await roundTerms(source.address)]);
      await activate(0n); // nobody joined

      await viem.assertions.revertWithCustomError(cover.write.observe([0n]), cover, 'WrongPhase');
    });

    void it('works up to one second before expiry and reverts at expiry', async () => {
      const id = await activeRound();
      const { expiry } = await state(id);
      await source.write.set([LOW, BigInt(expiry - 2)]);
      await setNextBlockTime(expiry - 1);
      await cover.write.observe([id]);

      await setNextBlockTime(expiry);
      await viem.assertions.revertWithCustomError(cover.write.observe([id]), cover, 'RoundExpired');
    });

    void it('leaves a round closed after expiry active and not triggered', async () => {
      const id = await createRound();
      await increaseTime(3 * 3600);
      await cover.write.closeJoining([id]);
      await finishClosing(cover, id);
      await source.write.set([LOW, BigInt(await chainTime())]);

      await viem.assertions.revertWithCustomError(cover.write.observe([id]), cover, 'RoundExpired');
      const { phase, triggered } = await state(id);
      assert.deepEqual({ phase, triggered }, running);
    });
  });

  void describe('ChainlinkSource', () => {
    async function chainlink(decimals: number) {
      const feed = await viem.deployContract('TestChainlinkFeed', [decimals]);
      const adapter = await viem.deployContract('ChainlinkSource', [feed.address]);
      return { feed, adapter };
    }

    // [decimals of the feed, its answer, the price with 8 decimals]
    const cases: [number, bigint, bigint][] = [
      [8, 95_000_000n, 95_000_000n],
      [0, 1n, 100_000_000n],
      [6, 950_000n, 95_000_000n],
      [18, 950_000_000_000_000_000n, 95_000_000n],
      // Anything above a price with 8 decimals rounds up, never down to it.
      [18, 950_000_000_000_000_001n, 95_000_001n],
      [18, 950_000_009_999_999_999n, 95_000_001n],
      [9, 950_000_001n, 95_000_001n],
      [18, 1n, 1n],
      // A price that is not positive is reported as zero, which QuietCover rejects.
      [8, 0n, 0n],
      [8, -1n, 0n],
      [18, -950_000_000_000_000_000n, 0n],
    ];
    for (const [decimals, answer, price8] of cases) {
      void it(`turns ${String(answer)} with ${String(decimals)} decimals into ${String(price8)}`, async () => {
        const { feed, adapter } = await chainlink(decimals);
        await feed.write.set([answer, 1_234n]);

        assert.deepEqual(await adapter.read.read(), [price8, 1_234n]);
        assert.equal(await adapter.read.isDemo(), false);
      });
    }

    void it('reverts for a feed with more than 18 decimals', async () => {
      const { feed, adapter } = await chainlink(19);
      await feed.write.set([1n, 1n]);

      await viem.assertions.revertWithCustomError(adapter.read.read(), adapter, 'UnsupportedDecimals');
    });
  });

  void describe('a round on three kinds of source', () => {
    async function threeSources() {
      const feed = await viem.deployContract('TestChainlinkFeed', [8]);
      const chainlink = await viem.deployContract('ChainlinkSource', [feed.address]);
      const demo = await viem.deployContract('DemoPriceFeed', ['Demo USDT/USD']);
      const id = await activeRound([chainlink.address, demo.address, source.address]);

      /** Publishes all three prices and reads them at `time`. */
      async function read(time: number, chainlinkPrice: bigint, demoPrice: bigint, otherPrice: bigint) {
        const now = BigInt(await chainTime());
        await feed.write.set([chainlinkPrice, now]);
        await demo.write.setPrice([demoPrice]);
        await source.write.set([otherPrice, now]);
        await setNextBlockTime(time);
        await cover.write.observe([id]);
        return state(id);
      }
      return { read };
    }

    void it('is low only when all three are, and then triggers', async () => {
      const { read } = await threeSources();
      const t = await soon();

      assert.equal((await read(t, TRIGGER + 1n, LOW, LOW)).lowSince, 0);
      assert.equal((await read(t + 10, LOW, TRIGGER + 1n, LOW)).lowSince, 0);
      assert.equal((await read(t + 20, LOW, LOW, TRIGGER + 1n)).lowSince, 0);
      assert.equal((await read(t + 30, TRIGGER, TRIGGER, TRIGGER)).lowSince, t + 30);
      await read(t + 60, TRIGGER, TRIGGER, TRIGGER);
      assert.equal((await read(t + 90, TRIGGER, TRIGGER, TRIGGER)).phase, TRIGGERED);
    });

    void it('reverts for a negative price from the Chainlink feed', async () => {
      const { read } = await threeSources();

      await viem.assertions.revertWithCustomError(read(await soon(), -1n, LOW, LOW), cover, 'InvalidPrice');
    });
  });
});
