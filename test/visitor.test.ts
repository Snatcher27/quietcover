import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Address } from 'viem';

import { deploy } from '../scripts/deploy.ts';
import { keepOnce, PHASE, readRound } from '../scripts/keeper.ts';
import { loadParticipants } from '../scripts/rehearsal.ts';
import { maintain, visitorRound, type VisitorOptions } from '../scripts/visitor.ts';
import {
  chainTime,
  collect,
  decryptFilledCover,
  increaseTime,
  join as joinRound,
  UNIT,
  viem,
  zama,
} from './helpers.js';
import { localChain } from './local.js';

void describe('visitor rounds', async function () {
  const publicClient = await viem.getPublicClient();
  const visitor = (await viem.getWalletClients())[1].account.address;
  const transactions = (address: Address) => publicClient.getTransactionCount({ address });

  /** A deployment, and everything `visitorRound` needs. */
  async function prepared() {
    const made = await localChain();
    const deployment = await deploy(made.context('deploy.json'), made.options);
    const keysFile = join(made.folder, 'keys.json');
    const options = (change: Partial<VisitorOptions> = {}): VisitorOptions => ({
      ...made.context('visitor.json'),
      zama,
      deployment,
      keysFile,
      ...change,
    });
    const cover = await viem.getContractAt('QuietCover', deployment.quietCover);
    const keeper = () => ({ ...made.context('visitor.json'), cover: cover.address, zama });
    const wallets = () => loadParticipants(keysFile).map((wallet) => wallet.account);
    /** The names of the transactions confirmed for visitor rounds. */
    const names = () =>
      (
        JSON.parse(readFileSync(join(made.folder, 'visitor.json'), 'utf8')) as {
          log: { name: string; hash?: string }[];
        }
      ).log.flatMap((entry) => (entry.hash ? [entry.name] : []));
    return { ...made, deployment, options, cover, keeper, wallets, names };
  }

  /** Each test wallet's cover or capital in a round, decrypted with its own key. */
  async function amounts({ cover, wallets }: Awaited<ReturnType<typeof prepared>>, id: bigint) {
    return Promise.all(
      wallets()
        .slice(0, 6)
        .map(async (account) => {
          const [, covered, deposit] = await cover.read.getPosition([id, account.address]);
          const read = (handle: `0x${string}`) => zama.decrypt64(handle, cover.address, account);
          return (await read(covered)) + (await read(deposit));
        }),
    );
  }

  /** The seventh wallet gets test money and joins, as on the website. */
  async function visit(made: Awaited<ReturnType<typeof prepared>>, id: bigint, amount: bigint) {
    const token = await viem.getContractAt('TestWrapper', made.token.address);
    await made.underlying.write.mint([visitor, amount]);
    await made.underlying.write.approve([token.address, amount], { account: visitor });
    await token.write.wrap([visitor, amount], { account: visitor });
    await token.write.setOperator([made.cover.address, 2 ** 48 - 1], { account: visitor });
    await joinRound(made.cover, id, visitor, true, amount);
  }

  void it('lets one visitor see a whole round, as the seventh to join', async () => {
    const made = await prepared();
    const id = BigInt(await visitorRound(made.options()));

    const round = await readRound(made.keeper(), id);
    assert.deepEqual([round.phase, round.participants, round.maxParticipants], [PHASE.joining, 6, 12]);
    assert.deepEqual(round.sources, [made.deployment.publicDemoFeed]);
    assert.deepEqual([round.lowFor, round.maxGap], [120, 100]);
    assert.equal(round.expiry - round.cutoff, 2 * 3600);
    const left = round.cutoff - (await chainTime());
    assert.ok(left > 3000 && left <= 3600, `${String(left)} s left to join`);

    await visit(made, id, 1_000n * UNIT);
    await increaseTime(3600);
    await keepOnce(made.keeper());
    assert.equal((await readRound(made.keeper(), id)).phase, PHASE.active);
    await made.cover.write.revealMyCover([id], { account: visitor });
    assert.equal(await decryptFilledCover(made.cover, id, visitor), 1_000n * UNIT);

    const feed = await viem.getContractAt('PublicDemoFeed', round.sources[0]);
    await feed.write.drop({ account: visitor });
    for (const wait of [5, 90, 40]) {
      await increaseTime(wait);
      await made.cover.write.observe([id], { account: visitor });
    }
    await keepOnce(made.keeper());

    assert.equal((await readRound(made.keeper(), id)).phase, PHASE.settled);
    assert.equal((await collect(made.cover, id, visitor)).payout, 1_000n * UNIT);
  });

  void it('takes the times to join and run from the options', async () => {
    const made = await prepared();
    const id = BigInt(await visitorRound(made.options({ join: 900, term: 1800 })));
    const round = await readRound(made.keeper(), id);
    assert.equal(round.expiry - round.cutoff, 1800);
    assert.ok(round.cutoff - (await chainTime()) <= 900);
  });

  void it('refuses too short a joining time before spending anything', async () => {
    const made = await prepared();
    const sent = await transactions(made.account.address);
    await assert.rejects(visitorRound(made.options({ join: 299 })), /at least 300 s/);
    await assert.rejects(visitorRound(made.options({ term: 400 })), /at least 420 s/);
    assert.equal(await transactions(made.account.address), sent);
  });

  void it('varies the amounts, and tops up no wallet that has enough private money', async () => {
    const made = await prepared();
    const first = BigInt(await visitorRound(made.options()));
    const wrapped = made.names().filter((name) => name.startsWith('wrap')).length;
    assert.equal(wrapped, 6);
    const second = BigInt(await visitorRound(made.options()));

    assert.notEqual(second, first);
    assert.equal(made.names().filter((name) => /^(mint|approve|wrap|set operator)/.test(name)).length, 14);
    const [a, b] = [await amounts(made, first), await amounts(made, second)];
    assert.notDeepEqual(a, b);
    const usual = [500n, 300n, 200n, 5_000n, 3_000n, 2_000n];
    for (const amounts of [a, b]) {
      for (const [i, amount] of amounts.entries()) {
        assert.ok(amount * 10n >= usual[i] * UNIT * 9n && amount * 10n <= usual[i] * UNIT * 11n, String(amount));
      }
    }
  });

  /** Fails the encryption of the join number `failing`, once. */
  function failingAt(failing: number): typeof zama {
    let calls = 0;
    return {
      ...zama,
      encryptJoin: (...args) =>
        ++calls === failing ? Promise.reject(new Error('connection lost')) : zama.encryptJoin(...args),
    };
  }

  void it('finishes a round that a stopped run left, without paying for any step twice', async () => {
    const made = await prepared();
    await assert.rejects(visitorRound(made.options({ zama: failingAt(3) })), /connection lost/);

    const id = await visitorRound(made.options());
    assert.equal((await readRound(made.keeper(), BigInt(id))).participants, 6);
    const paid = made.names().filter((name) => !name.startsWith('fund:'));
    assert.equal(paid.filter((name) => name.startsWith('create')).length, 1);
    assert.equal(paid.filter((name) => name.startsWith('join')).length, 6);
    assert.equal(new Set(paid).size, paid.length);
  });

  void it('leaves a round whose joining closed before it was filled, and opens another', async () => {
    const made = await prepared();
    await assert.rejects(visitorRound(made.options({ zama: failingAt(3) })), /connection lost/);
    await increaseTime(3600);

    const id = await visitorRound(made.options());
    assert.equal(id, 3);
    assert.equal((await readRound(made.keeper(), 3n)).participants, 6);
  });

  void it('keeps as many visitor rounds open for joining as asked, serving all rounds', async () => {
    const made = await prepared();
    const count = () => made.cover.read.roundCount();
    const run = (wanted = 1) => maintain({ ...made.options(), wanted });

    // The deployment's demo round has nobody in it, so it does not count.
    await run();
    assert.equal(await count(), 3n);
    const sent = await transactions(made.account.address);
    await run();
    assert.equal(await transactions(made.account.address), sent);
    await run(2);
    assert.equal(await count(), 4n);

    // With less than five minutes left to join, a round no longer counts.
    const { cutoff } = await readRound(made.keeper(), 3n);
    await increaseTime(cutoff - 200 - (await chainTime()));
    await run();
    assert.equal(await count(), 5n);
    // The keeper's work is done in the same run.
    await increaseTime(300);
    await run();
    assert.equal((await readRound(made.keeper(), 2n)).phase, PHASE.active);
  });

  void it('finishes an unfinished round first when maintaining', async () => {
    const made = await prepared();
    await assert.rejects(maintain({ ...made.options({ zama: failingAt(3) }), wanted: 1 }), /connection lost/);
    await maintain({ ...made.options(), wanted: 1 });
    assert.equal(await made.cover.read.roundCount(), 3n);
    assert.equal((await readRound(made.keeper(), 2n)).participants, 6);
  });

  void it('opens the next round even if serving another failed, and says it failed', async () => {
    const made = await prepared();
    await increaseTime(600);
    const broken = { ...zama, publicDecryptBool: () => Promise.reject(new Error('relayer is down')) };

    await assert.rejects(maintain({ ...made.options({ zama: broken }), wanted: 1 }), /round 1/);
    assert.equal(await made.cover.read.roundCount(), 3n);
  });
});
