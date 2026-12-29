import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseEventLogs, zeroAddress, zeroHash, type Address, type Hex } from 'viem';

import { DEMO } from '../scripts/deploy.ts';
import {
  chainTime,
  collect,
  decrypt64,
  decryptEnough,
  finishClosing,
  increaseTime,
  join,
  roundTerms,
  transactionHCU,
  UNIT,
  viem,
} from './helpers.js';

const [CLOSING, ACTIVE, TRIGGERED, CANCELLED, SETTLED] = [1, 2, 3, 4, 5];
const DROP = 600;
const { lowFor, maxGap } = DEMO;

void describe('DemoHelper', async function () {
  const publicClient = await viem.getPublicClient();
  const wallets = (await viem.getWalletClients()).map((wallet) => wallet.account.address);
  const [, visitor, stranger, ...others] = wallets;
  const six = others.slice(0, 6);

  async function deployAll() {
    const underlying = await viem.deployContract('TestUnderlying');
    const token = await viem.deployContract('TestWrapper', [underlying.address]);
    const cover = await viem.deployContract('QuietCover', [token.address]);
    const feed = await viem.deployContract('PublicDemoFeed');
    const helper = await viem.deployContract('DemoHelper', [cover.address, feed.address, token.address]);
    const balance = async (who: Address) =>
      decrypt64(await token.read.confidentialBalanceOf([who]), token.address, who);
    const round = async (id = 0n) => {
      const [, phase, , lowSince, lastReading, triggered] = await cover.read.getRound([id]);
      return { phase, lowSince, lastReading, triggered };
    };
    /** Asserts that the helper holds nothing and may move nothing. */
    const holdsNothing = async () => {
      assert.equal(await underlying.read.balanceOf([helper.address]), 0n);
      assert.equal(await underlying.read.allowance([helper.address, token.address]), 0n);
      assert.equal(await token.read.confidentialBalanceOf([helper.address]), zeroHash);
      assert.equal(await token.read.isOperator([visitor, helper.address]), false);
      assert.equal(await underlying.read.allowance([visitor, helper.address]), 0n);
    };
    const advance = async (dropPrice = false, [cleartexts, proof]: [Hex, Hex] = ['0x', '0x'], id = 0n) => {
      const hash = await helper.write.advance([id, dropPrice, cleartexts, proof], { account: visitor });
      await holdsNothing();
      return hash;
    };
    return { underlying, token, cover, feed, helper, balance, round, advance, holdsNothing };
  }
  type Made = Awaited<ReturnType<typeof deployAll>>;

  const demoTerms = async ({ feed }: Made) => ({
    ...(await roundTerms(feed.address)),
    maxParticipants: 7,
    closeWhenFull: true,
    lowFor,
    maxGap,
  });

  async function enter({ helper, token, cover }: Made, who: Address, buys: boolean, amount: bigint) {
    await helper.write.testMoney([amount], { account: who });
    await token.write.setOperator([cover.address, 2 ** 48 - 1], { account: who });
    await join(cover, 0n, who, buys, amount);
  }

  /** The answer that finishing needs. */
  async function answer({ cover }: Made): Promise<[Hex, Hex]> {
    const { cleartexts, proof } = await decryptEnough(cover, 0n);
    return [cleartexts, proof];
  }

  /** Round 0, filled by the visitor and six others, and closed. */
  async function closing(change = {}) {
    const made = await deployAll();
    await made.cover.write.createRound([{ ...(await demoTerms(made)), ...change }]);
    for (const [i, who] of six.entries()) await enter(made, who, i < 3, 100n * UNIT);
    await enter(made, visitor, true, 100n * UNIT);
    await made.cover.write.closeJoining([0n]);
    return made;
  }

  async function active(change = {}) {
    const made = await closing(change);
    await finishClosing(made.cover, 0n);
    return made;
  }

  void it('takes a lone visitor from an empty wallet to a payout in 8 transactions', async () => {
    const made = await deployAll();
    const { helper, token, cover, feed, round, advance, balance } = made;
    await cover.write.createRound([await demoTerms(made)]);
    for (const [i, who] of six.entries()) await enter(made, who, i < 3, 1_000n * UNIT);
    const before = await publicClient.getTransactionCount({ address: visitor });
    assert.equal(await token.read.confidentialBalanceOf([visitor]), zeroHash);

    await helper.write.testMoney([20n * UNIT], { account: visitor });
    await made.holdsNothing();
    assert.equal(await balance(visitor), 20n * UNIT);
    await token.write.setOperator([cover.address, 2 ** 48 - 1], { account: visitor });
    await join(cover, 0n, visitor, true, 1_000n * UNIT);
    assert.equal(await balance(visitor), 0n);
    await cover.write.closeJoining([0n], { account: visitor });

    await advance(true, await answer(made));
    const started = await round();
    assert.deepEqual([started.phase, started.lowSince], [ACTIVE, await chainTime()]);
    assert.equal(await feed.read.droppedUntil(), BigInt(started.lowSince + DROP));
    await increaseTime(60);
    await advance();
    assert.deepEqual([(await round()).phase, (await round()).lowSince], [ACTIVE, started.lowSince]);
    await increaseTime(30);
    await advance();
    assert.deepEqual([(await round()).phase, (await round()).triggered], [SETTLED, true]);

    // 3,000 of capital against 4,000 asked: three quarters filled, and a quarter of the premium back.
    const { payout } = await collect(cover, 0n, visitor);
    assert.equal(payout, 755n * UNIT);
    assert.equal(await balance(visitor), payout);
    assert.equal((await publicClient.getTransactionCount({ address: visitor })) - before, 8);
  });

  void it('gives the caller exactly the amount, whatever a stranger sent it before', async () => {
    const { underlying, token, helper, balance } = await deployAll();
    await underlying.write.mint([helper.address, 5n * UNIT]);
    await underlying.write.mint([stranger, 3n * UNIT]);
    await underlying.write.approve([token.address, 3n * UNIT], { account: stranger });
    await token.write.wrap([helper.address, 3n * UNIT], { account: stranger });
    const sealed = await token.read.confidentialBalanceOf([helper.address]);

    for (const total of [100n, 200n]) {
      await helper.write.testMoney([100n * UNIT], { account: visitor });
      assert.equal(await balance(visitor), total * UNIT);
    }
    assert.equal(await underlying.read.balanceOf([visitor]), 0n);
    // What was sent stays where it is, and nobody may move it.
    assert.equal(await underlying.read.balanceOf([helper.address]), 5n * UNIT);
    assert.equal(await underlying.read.allowance([helper.address, token.address]), 0n);
    assert.equal(await token.read.confidentialBalanceOf([helper.address]), sealed);
  });

  void it('refuses addresses without code, and has no way in but its two calls', async () => {
    const { cover, feed, token, helper } = await deployAll();
    const good = [cover.address, feed.address, token.address] as const;
    for (const wrong of [0, 1, 2]) {
      for (const empty of [stranger, zeroAddress]) {
        const args = good.map((address, i) => (i === wrong ? empty : address)) as [Address, Address, Address];
        await assert.rejects(viem.deployContract('DemoHelper', args), /NoCode/);
      }
    }
    const writes = helper.abi.flatMap((item) =>
      item.type === 'function' && item.stateMutability !== 'view' ? [`${item.name} ${item.stateMutability}`] : [],
    );
    assert.deepEqual(writes.sort(), ['advance nonpayable', 'testMoney nonpayable']);
  });

  void it('stops after a round is cancelled, leaving the price alone', async () => {
    const made = await deployAll();
    await made.cover.write.createRound([await demoTerms(made)]);
    await increaseTime(3600);
    await made.cover.write.closeJoining([0n]);

    await made.advance(true, await answer(made));
    assert.equal((await made.round()).phase, CANCELLED);
    assert.equal(await made.feed.read.droppedUntil(), 0n);
    await assert.rejects(made.advance(true), /NothingToDo/);
  });

  void it('refuses a wrong answer while closing', async () => {
    const made = await closing();
    const [, proof] = await answer(made);
    await assert.rejects(made.advance(true, [`0x${'0'.repeat(64)}`, proof]));
    await assert.rejects(made.advance(true));
    assert.equal((await made.round()).phase, CLOSING);
    assert.equal(await made.feed.read.droppedUntil(), 0n);
  });

  void it('leaves the price up unless asked, and clears the timer with a high reading', async () => {
    const made = await closing();
    await made.advance(false, await answer(made));
    assert.deepEqual(await made.round(), {
      phase: ACTIVE,
      lowSince: 0,
      lastReading: await chainTime(),
      triggered: false,
    });
    assert.equal(await made.feed.read.droppedUntil(), 0n);

    await made.advance(true);
    assert.equal((await made.round()).lowSince, await chainTime());
    await increaseTime(DROP);
    await made.advance();
    assert.equal((await made.round()).lowSince, 0);
  });

  void it('goes on when somebody else has taken a step first', async () => {
    const made = await closing();
    const { cover, feed, round, advance } = made;
    const given = await answer(made);
    await assert.rejects(advance(true, given, 1n), /UnknownRound/);

    // Finished and dropped by others: the answer is not needed any more, nor is a drop.
    await finishClosing(cover, 0n);
    await feed.write.drop({ account: stranger });
    const until = await feed.read.droppedUntil();
    await advance(true, given);
    assert.equal(await feed.read.droppedUntil(), until);
    const { lowSince } = await round();
    assert.equal(lowSince, await chainTime());

    // Checked by others, up to the trigger: only settling is left.
    for (const wait of [50, 45]) {
      await increaseTime(wait);
      await cover.write.observe([0n], { account: stranger });
    }
    assert.equal((await round()).phase, TRIGGERED);
    await advance(true, ['0x1234', '0x']);
    assert.equal((await round()).phase, SETTLED);

    // And settled: nothing is left, so nobody pays for a transaction that does nothing.
    await assert.rejects(advance(true), /NothingToDo/);
  });

  void it('has nothing to do while a round takes joiners', async () => {
    const made = await deployAll();
    await made.cover.write.createRound([await demoTerms(made)]);
    await assert.rejects(made.advance(true), /NothingToDo/);
    assert.equal(await made.feed.read.droppedUntil(), 0n);
  });

  void it('starts the timer again after a missed gap, and still finishes in the same drop', async () => {
    const { advance, round } = await active();
    await advance(true);
    await increaseTime(maxGap + 1);
    await advance();
    const { phase, lowSince } = await round();
    assert.deepEqual([phase, lowSince], [ACTIVE, await chainTime()]);
    for (const wait of [60, 35]) {
      await increaseTime(wait);
      await advance(true);
    }
    assert.equal((await round()).phase, SETTLED);
  });

  void it('serves a round on the earlier terms, 120 seconds with gaps of 100', async () => {
    const { advance, round } = await active({ lowFor: 120, maxGap: 100 });
    await advance(true);
    await increaseTime(95);
    await advance();
    assert.equal((await round()).phase, ACTIVE);
    await increaseTime(30);
    await advance();
    assert.equal((await round()).phase, SETTLED);
  });

  void it("gives the feed's own error while it rests, and can finish closing without a drop", async () => {
    const made = await closing();
    await made.feed.write.drop({ account: stranger });
    await increaseTime(DROP);
    const given = await answer(made);
    await assert.rejects(made.advance(true, given), /DropRefused/);
    assert.equal((await made.round()).phase, CLOSING);

    await made.advance(false, given);
    assert.equal((await made.round()).phase, ACTIVE);
    await assert.rejects(made.advance(true), /DropRefused/);
    await increaseTime(120);
    await made.advance(true);
    assert.equal((await made.round()).lowSince, await chainTime());
  });

  void it('settles a round whose cover has ended, without lowering the price', async () => {
    const { advance, round, feed } = await active();
    await increaseTime(7200);
    await advance(true);
    const { phase, triggered } = await round();
    assert.deepEqual([phase, triggered], [SETTLED, false]);
    assert.equal(await feed.read.droppedUntil(), 0n);
  });

  void it('refuses every round that has another source', async () => {
    const made = await deployAll();
    const aggregator = await viem.deployContract('TestChainlinkFeed', [8]);
    const chainlink = await viem.deployContract('ChainlinkSource', [aggregator.address]);
    const owned = await viem.deployContract('DemoPriceFeed', ['Demo USDT/USD']);
    const lists = [[chainlink.address], [owned.address], [made.feed.address, chainlink.address]];
    for (const [id, sources] of lists.entries()) {
      const terms = { ...(await demoTerms(made)), sources, maxAges: sources.map(() => 300) };
      await made.cover.write.createRound([terms]);
      await assert.rejects(made.advance(true, undefined, BigInt(id)), /NotADemoRound/);
    }
  });

  void it("adds no event of its own, and stays within Zama's limits per transaction", async () => {
    const made = await closing();
    const { cover, feed, helper, advance } = made;
    const cost = async (hash: Hex) => {
      const { total, depth } = await transactionHCU(hash);
      const { logs } = await publicClient.getTransactionReceipt({ hash });
      assert.ok(logs.every((log) => log.address !== helper.address.toLowerCase()));
      const names = parseEventLogs({ abi: [...cover.abi, ...feed.abi], logs }).map((log) => log.eventName as string);
      return { total, depth, names };
    };
    const start = await cost(await advance(true, await answer(made)));
    assert.deepEqual(start.names, ['PublicDecryptionVerified', 'PhaseChanged', 'Dropped', 'Reading']);
    await increaseTime(60);
    const check = await cost(await advance());
    assert.deepEqual(check, { total: 0, depth: 0, names: ['Reading'] });
    await increaseTime(35);
    const finish = await cost(await advance());
    assert.deepEqual(finish.names, ['Reading', 'PhaseChanged', 'PhaseChanged']);

    // A round cannot start and finish in one transaction, but even both together would fit.
    assert.ok(start.total > 0 && finish.total > 0);
    assert.ok(start.total + finish.total < 20_000_000);
    assert.ok(start.depth + finish.depth < 5_000_000, `${String(start.depth)} + ${String(finish.depth)}`);
  });
});
