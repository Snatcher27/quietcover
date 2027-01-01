import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { decodeFunctionData, encodeFunctionData, keccak256, parseAbi, toHex, type Address, type Hex } from 'viem';

import { artifact } from '../scripts/chain.ts';
import { deploy, deployDemoHelper, deployDemoPairs, requireDeployment } from '../scripts/deploy.ts';
import { keepOnce, PHASE, readRound } from '../scripts/keeper.ts';
import { loadParticipants } from '../scripts/rehearsal.ts';
import { joinOpenRound, maintain, visitorAmounts, visitorRound, type VisitorOptions } from '../scripts/visitor.ts';
import {
  chainTime,
  collect,
  decryptFilledCover,
  finishClosing,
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
  const secret = keccak256(toHex('a secret of the test'));
  const CHAIN_ID = 31337;

  /** A gas price the test chain accepts, held still so that limits can be set against it. */
  const price = 10n ** 10n;
  const steady = { ...publicClient, getGasPrice: () => Promise.resolve(price) };

  /** A deployment with so many demo prices, and everything `visitorRound` needs. */
  async function prepared(prices = 1) {
    const made = await localChain();
    let deployment = await deploy(made.context('deploy.json'), made.options);
    if (prices > 1) {
      await deployDemoHelper(made.context('deploy.json'), made.options.path);
      await deployDemoPairs(made.context('deploy.json'), made.options.path, prices);
      deployment = requireDeployment(made.options.path);
    }
    const keysFile = join(made.folder, 'keys.json');
    const options = (change: Partial<VisitorOptions> = {}): VisitorOptions => ({
      ...made.context('visitor.json'),
      zama,
      deployment,
      keysFile,
      secret,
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

  const DAY = 24 * 3600;
  const feedOf = async (made: Awaited<ReturnType<typeof prepared>>) =>
    viem.getContractAt('PublicDemoFeed', made.deployment.publicDemoFeed ?? '0x');
  const drop = async (made: Awaited<ReturnType<typeof prepared>>) =>
    (await feedOf(made)).write.drop({ account: visitor });

  void it('lets one visitor go from joining to a payout in minutes', async () => {
    const made = await prepared();
    const id = BigInt(await visitorRound(made.options()));

    const round = await readRound(made.keeper(), id);
    assert.deepEqual([round.phase, round.participants, round.maxParticipants], [PHASE.joining, 6, 7]);
    assert.equal(round.closeWhenFull, true);
    assert.deepEqual(round.sources, [made.deployment.publicDemoFeed]);
    assert.deepEqual([round.lowFor, round.maxGap], [90, 89]);
    assert.equal(round.expiry - round.cutoff, DAY);
    const left = round.cutoff - (await chainTime());
    assert.ok(left > 5 * DAY - 600 && left <= 5 * DAY, `${String(left)} s left to join`);

    // Days later, with no script running. The most one entry may ask: the others' capital covers it.
    await increaseTime(3 * DAY);
    const start = await chainTime();
    await visit(made, id, 10_000n * UNIT);
    await made.cover.write.closeJoining([id]);
    await finishClosing(made.cover, id);
    assert.equal((await readRound(made.keeper(), id)).phase, PHASE.active);
    await made.cover.write.revealMyCover([id], { account: visitor });
    assert.equal(await decryptFilledCover(made.cover, id, visitor), 10_000n * UNIT);

    await drop(made);
    for (const wait of [5, 80, 10]) {
      await increaseTime(wait);
      await made.cover.write.observe([id], { account: visitor });
    }
    await made.cover.write.settle([id]);
    assert.equal((await collect(made.cover, id, visitor)).payout, 10_000n * UNIT);
    assert.ok((await chainTime()) - start < 600);
  });

  void it('keeps a round within its own limits, and can cover in full whatever a lone visitor asks', async () => {
    const made = await prepared();
    const round = await readRound(made.keeper(), BigInt(await visitorRound(made.options())));
    const most = (seat: number) => {
      const many = Array.from({ length: 2_000 }, (_, id) =>
        visitorAmounts(secret, CHAIN_ID, made.cover.address, BigInt(id)),
      );
      return many.map((amounts) => amounts[seat]);
    };
    const seatsDrawn = [0, 1, 2, 3, 4, 5].map(most);
    for (const drawn of seatsDrawn) {
      assert.ok(drawn.every((amount) => amount >= round.minAmount && amount <= round.maxAmount));
    }
    const largest = (drawn: bigint[]) => drawn.reduce((a, b) => (a > b ? a : b));
    const smallest = (drawn: bigint[]) => drawn.reduce((a, b) => (a < b ? a : b));
    const asked = seatsDrawn.slice(0, 3).reduce((total, drawn) => total + largest(drawn), round.maxAmount);
    const capital = seatsDrawn.slice(3).reduce((total, drawn) => total + smallest(drawn), 0n);
    assert.ok(asked <= capital, `${String(asked)} asked against ${String(capital)}`);
  });

  void it('takes the times to join and run from the options', async () => {
    const made = await prepared();
    const id = BigInt(await visitorRound(made.options({ join: 2 * DAY, term: 1800 })));
    const round = await readRound(made.keeper(), id);
    assert.equal(round.expiry - round.cutoff, 1800);
    assert.ok(round.cutoff - (await chainTime()) <= 2 * DAY);
  });

  void it('refuses too short a joining time before spending anything', async () => {
    const made = await prepared();
    const sent = await transactions(made.account.address);
    await assert.rejects(visitorRound(made.options({ join: 2 * DAY - 1 })), /at least 172800 s/);
    await assert.rejects(visitorRound(made.options({ term: 389 })), /at least 390 s/);
    assert.equal(await transactions(made.account.address), sent);
  });

  const expected = (made: Awaited<ReturnType<typeof prepared>>, id: bigint) =>
    visitorAmounts(secret, CHAIN_ID, made.cover.address, id);

  void it('draws amounts that only the holder of the secret can work out', () => {
    const cover = '0x1111111111111111111111111111111111111111';
    const drawn = visitorAmounts(secret, 97, cover, 5n);
    assert.deepEqual(visitorAmounts(secret, 97, cover, 5n), drawn);
    for (const other of [
      visitorAmounts(keccak256(secret), 97, cover, 5n),
      visitorAmounts(secret, 31337, cover, 5n),
      visitorAmounts(secret, 97, '0x2222222222222222222222222222222222222222', 5n),
      visitorAmounts(secret, 97, cover, 6n),
    ]) {
      assert.ok(other.every((amount, seat) => amount !== drawn[seat]));
    }
    // Buyers 100 to 4,600, investors 8,000 to 10,000, to the smallest unit, over the whole range.
    const many = Array.from({ length: 200 }, (_, id) => visitorAmounts(secret, 97, cover, BigInt(id)));
    for (const [seat, low, high] of [
      [0, 100n, 4_600n],
      [1, 100n, 4_600n],
      [2, 100n, 4_600n],
      [3, 8_000n, 10_000n],
      [4, 8_000n, 10_000n],
      [5, 8_000n, 10_000n],
    ] as const) {
      const values = many.map((amounts) => amounts[seat]);
      assert.ok(values.every((value) => value >= low * UNIT && value <= high * UNIT));
      const span = (high - low) * UNIT;
      assert.ok(values.some((value) => value < low * UNIT + span / 10n));
      assert.ok(values.some((value) => value > high * UNIT - span / 10n));
      assert.equal(new Set(values).size, values.length);
      assert.ok(values.some((value) => value % UNIT !== 0n));
    }
  });

  void it('joins with those amounts, and writes none of them down', async () => {
    const made = await prepared();
    const first = BigInt(await visitorRound(made.options()));
    const second = BigInt(await visitorRound(made.options()));

    const journal = JSON.parse(readFileSync(join(made.folder, 'visitor.json'), 'utf8')) as { notes: object };
    const written = JSON.stringify([journal.notes, made.lines]);
    for (const id of [first, second]) {
      assert.deepEqual(await amounts(made, id), expected(made, id));
      for (const amount of expected(made, id)) assert.ok(!written.includes(String(amount)));
    }
    assert.ok(!written.includes(secret.slice(2)));
  });

  void it('tops wallets up by fixed sums, and none that has enough private money', async () => {
    const made = await prepared();
    await visitorRound(made.options());
    await visitorRound(made.options());

    assert.equal(made.names().filter((name) => /^(mint|approve|wrap|set operator)/.test(name)).length, 14);
    // What is wrapped is public, so it must say nothing about any amount.
    const log = (
      JSON.parse(readFileSync(join(made.folder, 'visitor.json'), 'utf8')) as { log: { hash?: Hex; name: string }[] }
    ).log;
    const abi = parseAbi(['function wrap(address to, uint256 amount)']);
    const wrapped = await Promise.all(
      log
        .filter((entry) => entry.name.startsWith('wrap'))
        .map(async (entry) => {
          const { input } = await publicClient.getTransaction({ hash: entry.hash ?? '0x' });
          return decodeFunctionData({ abi, data: input }).args[1];
        }),
    );
    // Ten rounds of the most a seat can take: a premium of 92, or 10,000 of capital.
    assert.deepEqual(
      wrapped,
      [920n, 920n, 920n, 100_000n, 100_000n, 100_000n].map((value) => value * UNIT),
    );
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
    assert.deepEqual(await amounts(made, BigInt(id)), expected(made, BigInt(id)));
  });

  void it('leaves a round whose joining closed before it was filled, and opens another', async () => {
    const made = await prepared();
    await assert.rejects(visitorRound(made.options({ zama: failingAt(3) })), /connection lost/);
    await increaseTime(5 * DAY);

    const id = await visitorRound(made.options());
    assert.equal(id, 3);
    assert.equal((await readRound(made.keeper(), 3n)).participants, 6);
  });

  void it('keeps three rounds open with a free place and a day to join, replacing used and expiring ones', async () => {
    const made = await prepared();
    const count = () => made.cover.read.roundCount();
    const run = (wanted = 3) => maintain({ ...made.options(), wanted });
    const phase = async (id: bigint) => (await readRound(made.keeper(), id)).phase;

    // Rounds 2, 3 and 4. The deployment's demo round has nobody in it, so it does not count.
    await run();
    assert.equal(await count(), 5n);
    const sent = await transactions(made.account.address);
    await run();
    assert.equal(await transactions(made.account.address), sent);

    // A visitor, or one wallet that pays nothing, takes the free place of round 2.
    await visit(made, 2n, 100n * UNIT);
    await run();
    assert.equal(await count(), 6n);
    // Closing it is the visitor's to do for a while.
    assert.equal(await phase(2n), PHASE.joining);
    await increaseTime(600);
    await run();
    assert.equal(await phase(2n), PHASE.active);

    // With less than a day left to join, a round no longer counts.
    const { cutoff } = await readRound(made.keeper(), 5n);
    await increaseTime(cutoff - DAY + 100 - (await chainTime()));
    await run();
    assert.equal(await count(), 9n);
    // The unused ones are closed at their cutoff, and settled when their cover ends.
    await increaseTime(DAY);
    await run();
    assert.equal(await phase(3n), PHASE.active);
    assert.equal(await phase(2n), PHASE.active);
    await increaseTime(DAY);
    await run();
    assert.equal(await phase(3n), PHASE.settled);
  });

  void it('leaves a visitor ten minutes for each step of their round before taking it', async () => {
    const made = await prepared();
    const run = () => maintain({ ...made.options(), wanted: 1 });
    const phase = async () => (await readRound(made.keeper(), 2n)).phase;
    const reading = async () => (await readRound(made.keeper(), 2n)).lastReading;
    /** Runs maintain nine minutes apart from the last step, then again after the tenth. */
    const takenOverAfterTenMinutes = async (before: number, after: number) => {
      await run();
      await increaseTime(540);
      await run();
      assert.equal(await phase(), before);
      await increaseTime(60);
      await run();
      assert.equal(await phase(), after);
    };
    await run();
    await visit(made, 2n, 100n * UNIT);

    await run();
    // Another round is open to the next visitor at once.
    assert.equal(await made.cover.read.roundCount(), 4n);
    // Closing and finishing.
    await takenOverAfterTenMinutes(PHASE.joining, PHASE.active);

    // Reading a low price.
    await drop(made);
    await run();
    assert.equal(await reading(), 0);
    await increaseTime(800);
    await drop(made);
    await run();
    assert.ok((await reading()) > 0);

    // Settling a round that the visitor triggered.
    for (const wait of [60, 40]) {
      await increaseTime(wait);
      await made.cover.write.observe([2n], { account: visitor });
    }
    await takenOverAfterTenMinutes(PHASE.triggered, PHASE.settled);
  });

  void it('gives each new step its own ten minutes', async () => {
    const made = await prepared();
    const run = () => maintain({ ...made.options(), wanted: 1 });
    const phase = async () => (await readRound(made.keeper(), 2n)).phase;
    await run();
    await visit(made, 2n, 100n * UNIT);
    await run();
    await increaseTime(600);
    // The visitor closes it late: finishing is still theirs for a while.
    await made.cover.write.closeJoining([2n], { account: visitor });
    await run();
    assert.equal(await phase(), PHASE.closing);
    await increaseTime(600);
    await run();
    assert.equal(await phase(), PHASE.active);
  });

  void it('takes no reading that the contract does not need', async () => {
    const made = await prepared();
    const run = () => maintain({ ...made.options(), wanted: 1 });
    await run();
    await visit(made, 2n, 100n * UNIT);
    await run();
    await increaseTime(600);
    await run();
    await increaseTime(3600);
    await run();
    // Past the time left to its visitor, the round is served as any other.
    await increaseTime(600);
    await run();
    assert.ok(!made.names().some((name) => name.startsWith('observe')));
    // A low price is read.
    await drop(made);
    await assert.doesNotReject(run());
    assert.ok(made.names().some((name) => name.startsWith('observe round 2')));
  });

  void it('waits out a drop of the demo price, sending nothing it would lose', async () => {
    const made = await prepared();
    // A round on the demo price that our wallets were not put into.
    const feeds = { sources: [made.deployment.publicDemoFeed ?? '0x'], maxAges: [86_400] };
    const other = await further(made, feeds);
    await drop(made);
    const sent = await transactions(made.account.address);

    await assert.rejects(visitorRound(made.options()), /nobody can join.*\$0\.90.*drop.*ends at 2\d{3}-.*run again/);
    await assert.rejects(joinOpenRound({ ...made.options(), id: other }), /nobody can join.*\$0\.90/);
    // A scheduled run is not a failure for it.
    await maintain({ ...made.options(), wanted: 1 });
    assert.match(made.lines.join('\n'), /nobody can join.*ends at.*no new visitor round/);
    assert.equal(await transactions(made.account.address), sent);
    assert.equal(await made.cover.read.roundCount(), 3n);

    await increaseTime(600);
    await maintain({ ...made.options(), wanted: 1 });
    assert.equal((await readRound(made.keeper(), 3n)).participants, 6);
  });

  /** The demo prices of a deployment, and the number of the one that each of these rounds is on, from 0. */
  const pricesOf = ({ deployment }: Awaited<ReturnType<typeof prepared>>) => [
    deployment.publicDemoFeed ?? '0x',
    ...(deployment.demoPairs ?? []).map(({ feed }) => feed),
  ];
  const priceOf = (made: Awaited<ReturnType<typeof prepared>>, ids: bigint[]) =>
    Promise.all(ids.map(async (id) => pricesOf(made).indexOf((await readRound(made.keeper(), id)).sources[0])));
  const dropPrice = async (made: Awaited<ReturnType<typeof prepared>>, number: number) =>
    (await viem.getContractAt('PublicDemoFeed', pricesOf(made)[number])).write.drop({ account: visitor });

  void it('gives each open round a demo price of its own, as far as there are prices', async () => {
    const made = await prepared(3);
    const run = (wanted: number) => maintain({ ...made.options(), wanted });
    // The deployment's own demo round can still be joined, so its price comes last.
    await run(3);
    assert.deepEqual(await priceOf(made, [1n, 2n, 3n, 4n]), [0, 1, 2, 0]);

    // The last place of round 3 is taken: nobody can join on its price any more, so the next round gets it.
    await visit(made, 3n, 100n * UNIT);
    await run(3);
    assert.deepEqual(await priceOf(made, [5n]), [2]);
    // A round on any of the prices is a visitor's own for a while, and counts towards the day's limit.
    assert.equal((await readRound(made.keeper(), 3n)).phase, PHASE.joining);
    assert.equal(await made.cover.read.roundCount(), 6n);
    await assert.rejects(
      maintain({ ...made.options({ daily: 4 }), wanted: 4 }),
      /4 visitor rounds in the last 24 hours/,
    );
  });

  void it('among prices with as few open rounds, takes one that is up and that nobody is using', async () => {
    const made = await prepared(3);
    // The deployment's own demo round has closed, and every price has no open round.
    await increaseTime(600);
    await dropPrice(made, 0);
    const run = () => maintain({ ...made.options(), wanted: 1 });
    await run();
    assert.deepEqual(await priceOf(made, [2n]), [1]);
    await visit(made, 2n, 100n * UNIT);
    // The first is still low, and a visitor is about to lower the second.
    await run();
    assert.deepEqual(await priceOf(made, [3n]), [2]);
  });

  void it('waits for a price that is low, and puts no second open round on another', async () => {
    const made = await prepared(2);
    await increaseTime(600);
    await visitorRound(made.options());
    // That one went to the price without a round that still runs.
    await dropPrice(made, 0);
    await maintain({ ...made.options(), wanted: 2 });
    assert.match(made.lines.join('\n'), /nobody can join.*ends at.*no new visitor round/);
    assert.equal(await made.cover.read.roundCount(), 3n);
    await increaseTime(600);
    await maintain({ ...made.options(), wanted: 2 });
    assert.deepEqual(await priceOf(made, [2n, 3n]), [1, 0]);
  });

  void it('leaves out a price that cannot be read, and fails if there is no other', async () => {
    const made = await prepared(3);
    const testClient = await viem.getTestClient();
    const breakPrice = (number: number) => testClient.setCode({ address: pricesOf(made)[number], bytecode: '0x' });
    await breakPrice(2);
    await maintain({ ...made.options(), wanted: 3 });
    assert.deepEqual(await priceOf(made, [2n, 3n, 4n]), [1, 0, 1]);
    const said = made.lines.filter((line) => line.includes(`price of ${pricesOf(made)[2]} is stale or unreadable`));
    assert.equal(said.length, 1);

    for (const number of [0, 1]) await breakPrice(number);
    await assert.rejects(maintain({ ...made.options(), wanted: 4 }), /no demo price can be read/);
    assert.equal(await made.cover.read.roundCount(), 5n);
  });

  void it('stops before joining if a drop starts while the round is being filled, and finishes later', async () => {
    const made = await prepared();
    let calls = 0;
    const dropping: typeof zama = {
      ...zama,
      encryptJoin: async (...args) => {
        if (++calls === 3) await drop(made);
        return zama.encryptJoin(...args);
      },
    };
    await assert.rejects(visitorRound(made.options({ zama: dropping })), /nobody can join/);
    assert.equal((await readRound(made.keeper(), 2n)).participants, 2);

    await increaseTime(600);
    assert.equal(await visitorRound(made.options()), 2);
    assert.equal((await readRound(made.keeper(), 2n)).participants, 6);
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

  void it('opens no round it could not see through, but goes on serving those there are', async () => {
    const made = await prepared();
    const id = BigInt(await visitorRound(made.options()));
    await increaseTime(5 * DAY);
    const sent = await transactions(made.account.address);
    const spent = made.context('visitor.json').sender.spent();
    // Enough to close and finish what there is, far from enough for a new round and its upkeep.
    const short = made.context('visitor.json', spent + 30_000_000n * price, steady);

    await assert.rejects(maintain({ ...made.options(short), wanted: 1 }), /MAX_SPEND_BNB.*no new visitor round/);
    assert.equal((await readRound(made.keeper(), id)).phase, PHASE.active);
    assert.equal(await made.cover.read.roundCount(), 3n);
    // Only the keeper's: rounds 0, 1 and 2 are closed and finished.
    assert.equal((await transactions(made.account.address)) - sent, 6);
    await assert.rejects(visitorRound(made.options(short)), /no new visitor round/);
    assert.equal(await made.cover.read.roundCount(), 3n);
  });

  void it('opens no round that the wallet could not pay to see through', async () => {
    const made = await prepared();
    const testClient = await viem.getTestClient();
    await testClient.setBalance({ address: made.account.address, value: 20_000_000n * price });
    const sent = await transactions(made.account.address);

    const options = made.options(made.context('visitor.json', undefined, steady));
    await assert.rejects(visitorRound(options), /wallet.*no new visitor round/);
    assert.equal(await transactions(made.account.address), sent);
  });

  void it('opens no more rounds in a day than its limit', async () => {
    const made = await prepared();
    const run = () => maintain({ ...made.options({ daily: 2 }), wanted: 3 });

    await assert.rejects(run(), /2 visitor rounds in the last 24 hours/);
    assert.equal(await made.cover.read.roundCount(), 4n);
    await increaseTime(DAY);
    await run();
    assert.equal(await made.cover.read.roundCount(), 5n);
  });

  void it('has a daily limit without being told one', async () => {
    const made = await prepared();
    for (let opened = 0; opened < 8; opened++) await visitorRound(made.options());
    await assert.rejects(visitorRound(made.options()), /8 visitor rounds in the last 24 hours/);
  });

  void it('does not read a finished round again in a later run', async () => {
    const made = await prepared();
    // The deployment's demo round has nobody in it, so it is cancelled.
    await increaseTime(600);
    await keepOnce(made.keeper());
    assert.equal((await readRound(made.keeper(), 1n)).phase, PHASE.cancelled);

    const asked: unknown[] = [];
    const watched = {
      ...publicClient,
      readContract: ((args: { functionName: string; args?: unknown[] }) => {
        if (args.functionName === 'getRound') asked.push(args.args?.[0]);
        return publicClient.readContract(args as never);
      }) as typeof publicClient.readContract,
    };
    const run = () => maintain({ ...made.options(made.context('visitor.json', undefined, watched)), wanted: 1 });
    // The first opens a round, for which the day's rounds are counted on the chain.
    await run();
    asked.length = 0;
    await run();
    assert.ok(asked.includes(0n));
    assert.ok(!asked.includes(1n), String(asked));
  });

  void it('does not wait for ever for an encryption', { timeout: 20_000 }, async () => {
    const made = await prepared();
    const silent = { ...zama, encryptJoin: () => new Promise<never>(() => undefined) };
    await assert.rejects(
      visitorRound({ ...made.options({ zama: silent }), encryptSeconds: 0.5 }),
      /encryption gave no answer within 0.5 s/,
    );
  });

  void it('opens another round at once if the one it had created closed before its id was noted', async () => {
    const made = await prepared();
    await assert.rejects(visitorRound(made.options({ zama: failingAt(1) })), /connection lost/);
    // As if the run had stopped between the round's creation and the note of its id.
    const path = join(made.folder, 'visitor.json');
    const journal = JSON.parse(readFileSync(path, 'utf8')) as { notes: Record<string, string> };
    journal.notes = Object.fromEntries(
      Object.entries(journal.notes).filter(([key]) => !key.startsWith('visitor round 0 ')),
    );
    writeFileSync(path, JSON.stringify(journal));
    await increaseTime(5 * DAY);

    assert.equal(await visitorRound(made.options()), 3);
  });

  void it('leaves a round that strangers filled, and opens another', async () => {
    const made = await prepared();
    await assert.rejects(visitorRound(made.options({ zama: failingAt(3) })), /connection lost/);
    const strangers = (await viem.getWalletClients()).slice(2, 7).map((wallet) => wallet.account.address);
    const token = await viem.getContractAt('TestWrapper', made.token.address);
    for (const stranger of strangers) {
      await token.write.setOperator([made.cover.address, 2 ** 48 - 1], { account: stranger });
      await joinRound(made.cover, 2n, stranger, true, UNIT);
    }
    assert.equal((await readRound(made.keeper(), 2n)).participants, 7);

    assert.equal(await visitorRound(made.options()), 3);
  });

  /** The names of our wallets' joins, in the order they were confirmed. */
  const joins = (made: Awaited<ReturnType<typeof prepared>>) => made.names().filter((name) => name.startsWith('join'));

  /** A further round like the live one, with `change` to its terms. */
  async function further(made: Awaited<ReturnType<typeof prepared>>, change: Record<string, unknown>) {
    const [live] = await made.cover.read.getRound([0n]);
    const cutoff = (await chainTime()) + 3600;
    const terms = { ...live, cutoff, expiry: cutoff + 24 * 3600, ...change };
    const data = encodeFunctionData({ abi: artifact('QuietCover').abi, functionName: 'createRound', args: [terms] });
    const id = await made.cover.read.roundCount();
    const { sender, account } = made.context('owner.json');
    await sender.send(`create ${String(id)}`, account, { to: made.cover.address, data });
    return id;
  }

  void it('joins the live round with our six wallets, and sends nothing when run again', async () => {
    const made = await prepared();
    await joinOpenRound({ ...made.options(), id: 0n });

    const round = await readRound(made.keeper(), 0n);
    assert.deepEqual([round.phase, round.participants], [PHASE.joining, 6]);
    assert.deepEqual(await amounts(made, 0n), expected(made, 0n));
    const seats = made.wallets();
    assert.deepEqual(
      joins(made),
      [0, 1, 2, 3, 4, 5].map((seat) => `join round 0 as ${seats[seat].address}`),
    );

    const sent = await transactions(made.account.address);
    await joinOpenRound({ ...made.options(), id: 0n });
    assert.equal(await transactions(made.account.address), sent);
    assert.equal(joins(made).length, 6);
  });

  void it('lets an investor join first if asked, with the same amounts', async () => {
    const made = await prepared();
    await joinOpenRound({ ...made.options(), id: 0n, investorFirst: true });

    const seats = made.wallets();
    assert.deepEqual(
      joins(made),
      [3, 0, 1, 2, 4, 5].map((seat) => `join round 0 as ${seats[seat].address}`),
    );
    assert.deepEqual(await amounts(made, 0n), expected(made, 0n));
  });

  void it('says so, and goes on, if somebody joined while the money was seen to', async () => {
    const made = await prepared();
    const token = await viem.getContractAt('TestWrapper', made.token.address);
    let calls = 0;
    // Encrypting comes after the wallets have their money, and before the first join is sent.
    const overtaken: typeof zama = {
      ...zama,
      encryptJoin: async (...args) => {
        if (++calls === 1) {
          await token.write.setOperator([made.cover.address, 2 ** 48 - 1], { account: visitor });
          await joinRound(made.cover, 0n, visitor, true, UNIT);
        }
        return zama.encryptJoin(...args);
      },
    };

    await joinOpenRound({ ...made.options({ zama: overtaken }), id: 0n, investorFirst: true });
    assert.equal((await readRound(made.keeper(), 0n)).participants, 7);
    assert.match(made.lines.join('\n'), /somebody joined round 0 first, so our investor's is not its first join/);
  });

  void it('joins a round in a deployment that has no public demo feed', async () => {
    const made = await prepared();
    const { publicDemoFeed: _, ...deployment } = made.deployment;
    await joinOpenRound({ ...made.options({ deployment }), id: 0n });
    assert.equal((await readRound(made.keeper(), 0n)).participants, 6);
    await assert.rejects(visitorRound(made.options({ deployment })), /no public demo feed/);
  });

  void it('finishes joining that a stopped run left, even with little time left', async () => {
    const made = await prepared();
    const stopped = made.options({ zama: failingAt(3) });
    await assert.rejects(joinOpenRound({ ...stopped, id: 0n, investorFirst: true }), /connection lost/);
    const { cutoff } = await readRound(made.keeper(), 0n);
    await increaseTime(cutoff - 600 - (await chainTime()));
    // Nobody can join on the price of three days ago.
    await made.chainlink.write.set([99_920_000n, BigInt(await chainTime())]);

    await joinOpenRound({ ...made.options(), id: 0n, investorFirst: true });
    assert.equal((await readRound(made.keeper(), 0n)).participants, 6);
    assert.equal(joins(made).length, 6);
    assert.equal(new Set(joins(made)).size, 6);
    assert.deepEqual(await amounts(made, 0n), expected(made, 0n));
  });

  void it('refuses a round our wallets cannot take part in, saying why, before sending anything', async () => {
    const made = await prepared();
    const dear = await further(made, { rateBps: 300 });
    const small = await further(made, { maxAmount: 5_000n * UNIT });
    const large = await further(made, { minAmount: 500n * UNIT });
    const taken = await further(made, { maxParticipants: 6 });
    const plain = await further(made, {});
    const token = await viem.getContractAt('TestWrapper', made.token.address);
    await token.write.setOperator([made.cover.address, 2 ** 48 - 1], { account: visitor });
    await joinRound(made.cover, taken, visitor, true, UNIT);
    await joinRound(made.cover, 0n, visitor, true, UNIT);
    const sent = await transactions(made.account.address);
    const refuses = (id: bigint, reason: RegExp, investorFirst = false) =>
      assert.rejects(joinOpenRound({ ...made.options(), id, investorFirst }), reason);

    await refuses(99n, /there is no round 99/);
    await refuses(dear, /rate of 300/);
    await refuses(small, /at most 5000 tokens.*up to 10000/);
    await refuses(large, /at least 500 tokens.*as little as 100/);
    await refuses(taken, /5 places left and 6 of our wallets/);
    await refuses(0n, /already has 1 participant, so an investor cannot join first/, true);
    await increaseTime(3600 - 600);
    await refuses(plain, /less than 900 s left to join/);
    await increaseTime(600);
    await refuses(plain, /is not open to join/);
    assert.equal(await transactions(made.account.address), sent);
  });

  void it('joins no round it could not pay to see through', async () => {
    const made = await prepared();
    const sent = await transactions(made.account.address);
    const short = made.context('visitor.json', 10_000_000n * price, steady);

    await assert.rejects(joinOpenRound({ ...made.options(short), id: 0n }), /MAX_SPEND_BNB.*not joining/);
    assert.equal(await transactions(made.account.address), sent);
  });
});
