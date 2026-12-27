import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  closeAndFinish,
  collect,
  contractBalance,
  deployCover,
  fund,
  increaseTime,
  join,
  roundTerms,
  tokenBalance,
  triggerRounds,
  UNIT,
  viem,
} from './helpers.js';

const [ACTIVE, TRIGGERED] = [2, 3];
const ONE = 1n << 14n;
const MAX_AMOUNT = 10_000n * UNIT;
const FUNDS = 200_000n * UNIT;

/** splitmix64, so the random rounds are the same on every run. */
function seededRandom(seed: bigint): (below: bigint) => bigint {
  let state = seed;
  return (below) => {
    state = BigInt.asUintN(64, state + 0x9e3779b97f4a7c15n);
    let z = state;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return (z ^ (z >> 31n)) % below;
  };
}

/** `amount` is what was asked for. `paid` is zero for an amount out of range. */
interface Member {
  isBuyer: boolean;
  amount: bigint;
  paid: bigint;
}

/**
 * 6 to 10 participants. The first 3 buy and the next 3 invest, so the round goes ahead; the rest
 * do either, some with an amount out of range. One side is shrunk so that both full and partial
 * fills happen.
 */
function randomMembers(random: (below: bigint) => bigint, rate: bigint): Member[] {
  const count = 6 + Number(random(5n));
  const smallBuyers = random(2n) === 0n;
  return Array.from({ length: count }, (_, i) => {
    const isBuyer = i < 3 || (i >= 6 && random(2n) === 0n);
    const invalid = i >= 6 && random(4n) === 0n;
    const largest = isBuyer === smallBuyers ? MAX_AMOUNT / 8n : MAX_AMOUNT;
    const amount = invalid ? MAX_AMOUNT + 1n + random(UNIT) : UNIT + random(largest - UNIT + 1n);
    const paid = invalid ? 0n : isBuyer ? (amount * rate + 9_999n) / 10_000n : amount;
    return { isBuyer, amount, paid };
  });
}

/** What each member of a round must be paid, computed in the clear. */
function expectedPayouts(members: Member[], triggered: boolean) {
  const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
  const buyers = members.filter((m) => m.isBuyer && m.paid > 0n);
  const capital = sum(members.filter((m) => !m.isBuyer).map((m) => m.paid));
  const asked = sum(buyers.map((m) => m.amount));
  const premiums = sum(buyers.map((m) => m.paid));
  const fill = asked > capital ? (capital * ONE) / asked : ONE;
  const owed = triggered ? (asked * fill) / ONE : 0n;
  const rate = ((capital + (premiums * fill) / ONE - owed) * ONE) / capital;

  const payouts = members.map((m) => {
    if (m.paid === 0n) return 0n;
    if (!m.isBuyer) return (m.paid * rate) / ONE;
    return (m.paid * (ONE - fill)) / ONE + (triggered ? (m.amount * fill) / ONE : 0n);
  });
  return { fill, payouts, total: sum(payouts), paid: sum(members.map((m) => m.paid)) };
}

void describe('QuietCover solvency', async function () {
  const wallets = await viem.getWalletClients();
  const [owner, , ...users] = wallets.map((w) => w.account.address);

  void it('pays 10 random rounds that share the contract no more than each was paid', async (t) => {
    const { token, feed } = await deployCover();
    const harness = await viem.deployContract('QuietCoverHarness', [token.address]);
    const cover = await viem.getContractAt('QuietCover', harness.address);
    const random = seededRandom(6n);
    for (const user of users.slice(0, 10)) await fund(token, cover, user, FUNDS);

    const rounds = [];
    for (let i = 0; i < 10; i++) {
      const id = BigInt(i);
      const rateBps = 1 + Number(random(1_000n));
      const terms = await roundTerms(feed.address);
      await cover.write.createRound([{ ...terms, rateBps, maxAmount: MAX_AMOUNT, maxParticipants: 10 }]);
      const members = randomMembers(random, BigInt(rateBps));
      for (const [j, m] of members.entries()) await join(cover, id, users[j], m.isBuyer, m.amount);
      const triggered = i % 2 === 0;
      rounds.push({ id, triggered, members, ...expectedPayouts(members, triggered) });
    }
    assert.ok(rounds.some((r) => r.fill === ONE) && rounds.some((r) => r.fill < ONE));

    let held = rounds.reduce((a, r) => a + r.paid, 0n);
    assert.equal(await contractBalance(harness, token, owner), held);

    await closeAndFinish(cover, ...rounds.map((r) => r.id));
    for (const { id } of rounds) assert.equal((await cover.read.getRound([id]))[1], ACTIVE);
    const triggeredIds = rounds.filter((r) => r.triggered).map((r) => r.id);
    await triggerRounds(cover, feed, triggeredIds);
    for (const id of triggeredIds) assert.equal((await cover.read.getRound([id]))[1], TRIGGERED);
    await increaseTime(3600);
    for (const { id } of rounds) await cover.write.settle([id]);

    let outstanding = held;
    for (const round of rounds) {
      let collected = 0n;
      for (const [j, expected] of round.payouts.entries()) {
        const before = await tokenBalance(token, users[j]);
        const { payout } = await collect(cover, round.id, users[j]);
        assert.equal(payout, expected, `round ${String(round.id)}, member ${String(j)}`);
        assert.equal((await tokenBalance(token, users[j])) - before, expected);
        collected += payout;
      }
      assert.equal(collected, round.total);
      assert.ok(collected <= round.paid, `round ${String(round.id)} overpaid`);

      // The contract holds exactly the rest, which covers every round not yet collected.
      const left = await contractBalance(harness, token, owner);
      assert.equal(held - left, collected);
      held = left;
      outstanding -= round.paid;
      assert.ok(held >= outstanding);
    }
    t.diagnostic(`left in the contract after all rounds: ${String(held)} units`);
  });
});
