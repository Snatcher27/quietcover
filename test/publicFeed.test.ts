import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseEventLogs, type Address } from 'viem';

import {
  chainTime,
  closeAndFinish,
  deployCover,
  fund,
  increaseTime,
  join,
  roundTerms,
  setNextBlockTime,
  UNIT,
  viem,
} from './helpers.js';

const PEG = 100_000_000n;
const LOW = 90_000_000n;
const DROP = 600;
const REST = 120;
const ACTIVE = 2;
const TRIGGERED = 3;

void describe('PublicDemoFeed', async function () {
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const wallets = (await viem.getWalletClients()).map((wallet) => wallet.account.address);
  const [stranger, other] = wallets.slice(7);

  const deployFeed = () => viem.deployContract('PublicDemoFeed');
  type Feed = Awaited<ReturnType<typeof deployFeed>>;

  /** The price in a block mined at `time`. */
  async function priceAt(feed: Feed, time: number) {
    await setNextBlockTime(time);
    await testClient.mine({ blocks: 1 });
    const { number } = await publicClient.getBlock();
    const [price8, updatedAt] = await feed.read.read({ blockNumber: number });
    assert.equal(updatedAt, BigInt(time));
    return price8;
  }

  /** `drop()` in a block mined at `time`. */
  async function dropAt(feed: Feed, time: number, who: Address = stranger) {
    await setNextBlockTime(time);
    return feed.write.drop({ account: who });
  }

  void it('says it is a demo that anyone can lower, and has no way to set a price', async () => {
    const feed = await deployFeed();
    assert.equal(await feed.read.isDemo(), true);
    assert.equal(await feed.read.label(), 'Demo USDT/USD, anyone can lower it');
    assert.equal(await feed.read.droppedUntil(), 0n);
    const writes = feed.abi.flatMap((item) =>
      item.type === 'function' && item.stateMutability !== 'view' && item.stateMutability !== 'pure'
        ? [[item.name, item.inputs.length]]
        : [],
    );
    assert.deepEqual(writes, [['drop', 0]]);
  });

  void it('stays at $1.00, always fresh, however long nobody touches it', async () => {
    const feed = await deployFeed();
    assert.equal(await priceAt(feed, (await chainTime()) + 1), PEG);
    assert.equal(await priceAt(feed, (await chainTime()) + 60 * 24 * 3600), PEG);
  });

  void it('is at $0.90 for ten minutes after anyone drops it, then returns by itself', async () => {
    const feed = await deployFeed();
    const start = (await chainTime()) + 10;
    const hash = await dropAt(feed, start);
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const [event] = parseEventLogs({ abi: feed.abi, logs: receipt.logs, eventName: 'Dropped' });
    assert.deepEqual([event.args.by.toLowerCase(), event.args.until], [stranger.toLowerCase(), BigInt(start + DROP)]);
    assert.equal(await feed.read.droppedUntil(), BigInt(start + DROP));

    assert.equal(await priceAt(feed, start + 1), LOW);
    assert.equal(await priceAt(feed, start + DROP - 1), LOW);
    assert.equal(await priceAt(feed, start + DROP), PEG);
    assert.equal(await priceAt(feed, start + DROP + 3600), PEG);
  });

  void it('refuses a second drop until two minutes after the first has ended', async () => {
    const feed = await deployFeed();
    const start = (await chainTime()) + 10;
    await dropAt(feed, start);

    // While low, and during the rest: the end does not move.
    for (const time of [start + 1, start + DROP - 1, start + DROP, start + DROP + REST - 1]) {
      await setNextBlockTime(time);
      await assert.rejects(feed.write.drop({ account: other }), /DropRefused/);
      assert.equal(await feed.read.droppedUntil(), BigInt(start + DROP));
    }
    await dropAt(feed, start + DROP + REST, other);
    assert.equal(await feed.read.droppedUntil(), BigInt(start + 2 * DROP + REST));
  });

  /** An active round on the feed with the timers of the first demo rounds and 3 buyers and 3 investors. */
  async function activeRound() {
    const { token, cover } = await deployCover();
    const feed = await deployFeed();
    const terms = await roundTerms(feed.address);
    await cover.write.createRound([{ ...terms, expiry: terms.cutoff + 7200, lowFor: 120, maxGap: 100, maxAges: [1] }]);
    for (const [i, user] of wallets.slice(1, 7).entries()) {
      await fund(token, cover, user, 1_000n * UNIT);
      await join(cover, 0n, user, i < 3, 100n * UNIT);
    }
    await closeAndFinish(cover, 0n);

    const round = async () => {
      const [, phase, , lowSince] = await cover.read.getRound([0n]);
      return { phase, lowSince };
    };
    const observeAt = async (time: number) => {
      await setNextBlockTime(time);
      await cover.write.observe([0n], { account: other });
      return round();
    };
    assert.equal((await round()).phase, ACTIVE);
    return { feed, observeAt, start: (await chainTime()) + 10 };
  }

  void it("lets a stranger's drop trigger a payout from readings taken by hand", async () => {
    const { feed, observeAt, start } = await activeRound();
    assert.deepEqual(await observeAt(start), { phase: ACTIVE, lowSince: 0 });
    await dropAt(feed, start + 5);
    assert.deepEqual(await observeAt(start + 30), { phase: ACTIVE, lowSince: start + 30 });
    assert.deepEqual(await observeAt(start + 120), { phase: ACTIVE, lowSince: start + 30 });
    assert.equal((await observeAt(start + 160)).phase, TRIGGERED);
  });

  void it('leaves time within one drop to miss the allowed gap and start the timer again', async () => {
    const { feed, observeAt, start } = await activeRound();
    await dropAt(feed, start);
    await observeAt(start + 60);
    // Too late: the timer restarts.
    assert.equal((await observeAt(start + 250)).lowSince, start + 250);
    await observeAt(start + 340);
    assert.equal((await observeAt(start + 420)).phase, TRIGGERED);
  });

  void it('resets the timer once the price has recovered', async () => {
    const { feed, observeAt, start } = await activeRound();
    await dropAt(feed, start);
    await observeAt(start + DROP - 90);
    assert.equal((await observeAt(start + DROP - 10)).lowSince, start + DROP - 90);
    // 70 seconds later, within the gap, the price is back.
    assert.deepEqual(await observeAt(start + DROP + 60), { phase: ACTIVE, lowSince: 0 });
  });

  void it('cannot carry a timer from one drop into the next, even with no reading in between', async () => {
    const { feed, observeAt, start } = await activeRound();
    await dropAt(feed, start);
    await observeAt(start + DROP - 80);
    await dropAt(feed, start + DROP + REST);
    const again = start + DROP + REST + 1;
    assert.deepEqual(await observeAt(again), { phase: ACTIVE, lowSince: again });
  });

  void it('cannot be used to stop a payout by dropping it over and over', async () => {
    const { feed, observeAt, start } = await activeRound();
    await dropAt(feed, start);
    let phase = ACTIVE;
    for (let time = start + 1; phase === ACTIVE; time += 50) {
      assert.ok(time < start + 200);
      await setNextBlockTime(time);
      await assert.rejects(feed.write.drop({ account: stranger }), /DropRefused/);
      await increaseTime(1);
      ({ phase } = await observeAt(time + 3));
    }
    assert.equal(phase, TRIGGERED);
  });
});
