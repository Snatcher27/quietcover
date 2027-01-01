import assert from 'node:assert/strict';
import { chmodSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { check } from 'prettier';
import { formatEther, getAddress, parseEther, type Address, type Hex } from 'viem';
import { generatePrivateKey } from 'viem/accounts';

import { createSender, readJson, SpendCapError } from '../scripts/chain.ts';
import {
  createChainlinkRound,
  createDemoRound,
  deploy,
  deployDemoHelper,
  deployDemoPairs,
  readDeployment,
  type Deployment,
} from '../scripts/deploy.ts';
import {
  cancelStuck,
  keeperTick,
  keepOnce,
  newMemory,
  PHASE,
  readRound,
  runKeeper,
  type KeeperContext,
} from '../scripts/keeper.ts';
import { checkPayouts, loadParticipants, rehearse, sweep, type Report } from '../scripts/rehearsal.ts';
import { chainTime, increaseTime, join as joinRound, viem, zama } from './helpers.js';
import { CHAIN, localChain } from './local.js';

const UNIT = 1_000_000n;

void describe('scripts', async function () {
  const publicClient = await viem.getPublicClient();

  const setup = () => localChain();

  const transactions = (address: Address) => publicClient.getTransactionCount({ address });
  const sleep = (seconds: number) => increaseTime(seconds);

  void describe('deploy', () => {
    void it('deploys once, records the addresses and two rounds, and pays nothing when run again', async () => {
      const { context, options, account } = await setup();
      const first = await deploy(context('deploy.json'), options);

      assert.deepEqual(Object.keys(first).sort(), [
        'chainlinkSource',
        'demoFeed',
        'demoRounds',
        'liveRound',
        'publicDemoFeed',
        'quietCover',
        'token',
        'underlying',
      ]);
      assert.deepEqual([first.liveRound, first.demoRounds], [0, [1]]);
      const cover = await viem.getContractAt('QuietCover', first.quietCover);
      const [live] = await cover.read.getRound([0n]);
      const [demo] = await cover.read.getRound([1n]);
      assert.equal(live.sources[0], first.chainlinkSource);
      assert.deepEqual(live.maxAges, [93_600]);
      assert.equal(demo.sources[0], first.publicDemoFeed);

      const sent = await transactions(account.address);
      assert.deepEqual(await deploy(context('deploy.json'), options), first);
      // Nor without the journal: the file and the chain are enough.
      assert.deepEqual(await deploy(context('other.json'), options), first);
      assert.equal(await transactions(account.address), sent);
    });

    /** Puts at `address` a contract that answers every call with `token`: an older QuietCover has
     * `token()` too, but not the current `createRound`. */
    async function olderCover(token: Address): Promise<Address> {
      const address: Address = `0x${Date.now().toString(16).padStart(40, '0')}`;
      const bytecode: Hex = `0x7f${'0'.repeat(24)}${token.slice(2)}5f5260205ff3`;
      await (await viem.getTestClient()).setCode({ address, bytecode });
      return getAddress(address);
    }

    /** A deployment file of an older QuietCover, with its rounds, and the price contracts to keep. */
    async function upgrading() {
      const made = await setup();
      const first = await deploy(made.context('deploy.json'), made.options);
      const old = await olderCover(made.token.address);
      const earlier = { ...first, quietCover: old, liveRound: 0, demoRounds: [1], chainlinkRounds: [5] };
      writeFileSync(made.options.path, JSON.stringify(earlier));
      const previous = { quietCover: old, liveRound: 0, demoRounds: [1], chainlinkRounds: [5] };
      return { ...made, first, old, previous };
    }

    function checkUpgraded(after: Deployment, { first, previous }: Awaited<ReturnType<typeof upgrading>>): Deployment {
      const { quietCover, liveRound, demoRounds, ...rest } = after;
      assert.ok(quietCover !== first.quietCover && quietCover !== previous.quietCover);
      assert.deepEqual([liveRound, demoRounds], [0, []]);
      const { quietCover: _, liveRound: __, demoRounds: ___, ...kept } = first;
      assert.deepEqual(rest, { ...kept, previous });
      return after;
    }

    void it('replaces an older QuietCover, keeping the price contracts, with a new live round only', async () => {
      const made = await upgrading();
      const { context, options, account } = made;
      const sent = await transactions(account.address);

      const after = checkUpgraded(await deploy(context('deploy.json'), { ...options, demo: null }), made);
      // The contract and the live round.
      assert.equal((await transactions(account.address)) - sent, 2);
      const cover = await viem.getContractAt('QuietCover', after.quietCover);
      assert.equal(await cover.read.roundCount(), 1n);
      assert.equal(await check(readFileSync(options.path, 'utf8'), { parser: 'json', printWidth: 120 }), true);

      assert.deepEqual(await deploy(context('deploy.json'), { ...options, demo: null }), after);
      assert.equal((await transactions(account.address)) - sent, 2);
    });

    void it('finishes a replacement that stopped, without deploying a second contract', async () => {
      const made = await upgrading();
      const { context, options, account, chainlink } = made;
      const sent = await transactions(account.address);
      // Stops once the contract is mined, before it is recorded: its code cannot be read.
      const dying = {
        ...publicClient,
        getCode: async (args: Parameters<typeof publicClient.getCode>[0]) => {
          const code = await publicClient.getCode(args);
          if ((await transactions(account.address)) > sent && code && code.length > 1_000) {
            const known = [made.first.demoFeed, made.first.publicDemoFeed, made.first.chainlinkSource];
            if (!known.includes(getAddress(args.address))) throw new Error('connection lost');
          }
          return code;
        },
      };
      const run = (client = publicClient) =>
        deploy(context('deploy.json', undefined, client), { ...options, demo: null });
      await assert.rejects(run(dying), /connection lost/);
      assert.equal(readDeployment(options.path).quietCover, made.old);

      // Then stops after recording it, before the live round.
      await chainlink.write.set([99_920_000n, BigInt((await chainTime()) - 27 * 3600)]);
      await assert.rejects(run(), /Chainlink price is not usable/);
      await chainlink.write.set([99_920_000n, BigInt(await chainTime())]);
      checkUpgraded(await run(), made);
      assert.equal((await transactions(account.address)) - sent, 2);
    });

    void it('creates further demo rounds, on the public demo feed', async () => {
      const { context, options } = await setup();
      const { quietCover, publicDemoFeed } = await deploy(context('deploy.json'), options);

      assert.equal(await createDemoRound(context('deploy.json'), options.path), 2);
      assert.deepEqual(readDeployment(options.path).demoRounds, [1, 2]);
      const cover = await viem.getContractAt('QuietCover', quietCover);
      const [terms] = await cover.read.getRound([2n]);
      assert.deepEqual(terms.sources, [publicDemoFeed]);
    });

    void it('opens further rounds on the Chainlink price, on the live terms, without touching the live one', async () => {
      const { context, options, account } = await setup();
      const first = await deploy(context('deploy.json'), options);
      const cover = await viem.getContractAt('QuietCover', first.quietCover);
      const [live] = await cover.read.getRound([0n]);

      assert.equal(await createChainlinkRound(context('deploy.json'), options.path, 3, 30), 2);
      const [terms] = await cover.read.getRound([2n]);
      const { cutoff, expiry, ...rest } = terms;
      const { cutoff: _, expiry: __, ...liveRest } = live;
      assert.deepEqual(rest, liveRest);
      const left = cutoff - (await chainTime());
      assert.ok(left > 3 * 86_400 - 60 && left <= 3 * 86_400, String(left));
      assert.equal(expiry - cutoff, 30 * 86_400);
      // Only the demo round may start its cover before the cutoff.
      const [demo] = await cover.read.getRound([1n]);
      assert.deepEqual([live.closeWhenFull, terms.closeWhenFull, demo.closeWhenFull], [false, false, true]);
      assert.deepEqual(readDeployment(options.path), { ...first, chainlinkRounds: [2] });

      assert.equal(await createChainlinkRound(context('deploy.json'), options.path, 1, 7), 3);
      assert.deepEqual(readDeployment(options.path).chainlinkRounds, [2, 3]);

      // A run that stopped before recording its round records the same one, and sends nothing.
      writeFileSync(options.path, JSON.stringify({ ...first, chainlinkRounds: [2] }));
      const sent = await transactions(account.address);
      assert.equal(await createChainlinkRound(context('deploy.json'), options.path, 1, 7), 3);
      assert.equal(await transactions(account.address), sent);
    });

    void it('succeeds on a node that serves old state once, and a run repeated opens no second round', async () => {
      const made = await setup();
      const first = await deploy(made.context('deploy.json'), made.options);
      const client = laggingClient();
      const sender = createSender({
        publicClient: client,
        chainId: CHAIN,
        cap: parseEther('5'),
        journalPath: join(made.folder, 'deploy.json'),
      });
      const context = { ...made.context('deploy.json'), publicClient: client, sender };
      const open = (joining: number, term: number) => createChainlinkRound(context, made.options.path, joining, term);

      assert.equal(await open(3, 30), 2);
      assert.match(made.lines.join('\n'), /round 2: joining until 2\d{3}-.*Z, cover until 2\d{3}-.*Z/);

      const sent = await transactions(made.account.address);
      await assert.rejects(open(3, 30), /round 2.*same term.*still open.*no second one/);
      assert.equal(await transactions(made.account.address), sent);
      assert.deepEqual(readDeployment(made.options.path), { ...first, chainlinkRounds: [2] });

      // Once joining has closed, the same may be opened again.
      await increaseTime(3 * 86_400);
      await made.chainlink.write.set([99_920_000n, BigInt(await chainTime())]);
      assert.equal(await open(3, 30), 3);
    });

    void it('opens no further Chainlink round on a stale price or for a number of days out of range', async () => {
      const { context, options, chainlink, account } = await setup();
      await deploy(context('deploy.json'), options);
      const sent = await transactions(account.address);
      const open = (joining: number, term: number) =>
        createChainlinkRound(context('deploy.json'), options.path, joining, term);

      for (const [joining, term] of [
        [0, 30],
        [3, 0],
        [3, 366],
        [1.5, 30],
      ] as const) {
        await assert.rejects(open(joining, term), /whole days, 1 to 365/);
      }
      await chainlink.write.set([99_920_000n, BigInt((await chainTime()) - 27 * 3600)]);
      await assert.rejects(open(3, 30), /Chainlink price is not usable/);
      assert.equal(await transactions(account.address), sent);
    });

    void it('adds the public demo feed to an earlier deployment, sending nothing else', async () => {
      const { context, options, account } = await setup();
      const first = await deploy(context('deploy.json'), options);
      const { publicDemoFeed, ...earlier } = first;
      writeFileSync(options.path, JSON.stringify(earlier));
      // Long enough for the owner's demo price to be old, which the deploy must leave as it is.
      await increaseTime(2 * 3600);
      const sent = await transactions(account.address);

      const second = await deploy(context('other.json'), options);
      assert.notEqual(second.publicDemoFeed, publicDemoFeed);
      assert.deepEqual({ ...second, publicDemoFeed }, first);
      assert.equal((await transactions(account.address)) - sent, 1);
    });

    void it('adds the demo helper to a deployment, once, changing nothing else', async () => {
      const { context, options, account } = await setup();
      const first = await deploy(context('deploy.json'), options);
      const sent = await transactions(account.address);

      const demoHelper = await deployDemoHelper(context('deploy.json'), options.path);
      assert.deepEqual(readDeployment(options.path), { ...first, demoHelper });
      assert.equal(await check(readFileSync(options.path, 'utf8'), { parser: 'json', printWidth: 120 }), true);
      const helper = await viem.getContractAt('DemoHelper', demoHelper);
      assert.deepEqual(
        [await helper.read.quietCover(), await helper.read.feed(), await helper.read.token()],
        [first.quietCover, first.publicDemoFeed, getAddress(first.token)],
      );
      assert.equal(await helper.read.underlying(), getAddress(first.underlying));

      assert.equal(await deployDemoHelper(context('deploy.json'), options.path), demoHelper);
      assert.equal(await deployDemoHelper(context('other.json'), options.path), demoHelper);
      // Stopped before it was recorded: the same one is found again.
      writeFileSync(options.path, JSON.stringify(first));
      assert.equal(await deployDemoHelper(context('deploy.json'), options.path), demoHelper);
      assert.equal((await transactions(account.address)) - sent, 1);
      // An ordinary deployment keeps it.
      assert.deepEqual(await deploy(context('deploy.json'), options), { ...first, demoHelper });
      assert.equal((await transactions(account.address)) - sent, 1);
    });

    void it('deploys no demo helper without the public feed, nor over an address that is something else', async () => {
      const { context, options, account } = await setup();
      const first = await deploy(context('deploy.json'), options);
      const sent = await transactions(account.address);
      const run = () => deployDemoHelper(context('deploy.json'), options.path);

      writeFileSync(options.path, JSON.stringify({ ...first, publicDemoFeed: undefined }));
      await assert.rejects(run(), /no public demo feed/);
      const other = await viem.deployContract('PublicDemoFeed');
      const helper = await viem.deployContract('DemoHelper', [first.quietCover, other.address, first.token]);
      for (const demoHelper of [first.quietCover, helper.address]) {
        writeFileSync(options.path, JSON.stringify({ ...first, demoHelper }));
        await assert.rejects(run(), /demoHelper .* is not the contract expected/);
      }
      assert.equal(await transactions(account.address), sent);
    });

    void it('drops the demo helper with the QuietCover it was made for, and deploys the next one', async () => {
      const made = await upgrading();
      const { context, options, old } = made;
      const feed = made.first.publicDemoFeed ?? '0x';
      const file = readDeployment(options.path);
      const before = await deployDemoHelper(context('deploy.json'), options.path);
      assert.equal(await (await viem.getContractAt('DemoHelper', before)).read.quietCover(), old);
      assert.deepEqual(readDeployment(options.path), { ...file, demoHelper: before });

      checkUpgraded(await deploy(context('deploy.json'), { ...options, demo: null }), made);
      const after = await deployDemoHelper(context('deploy.json'), options.path);
      assert.notEqual(after, before);
      const helper = await viem.getContractAt('DemoHelper', after);
      assert.equal(await helper.read.quietCover(), readDeployment(options.path).quietCover);
      assert.equal(await helper.read.feed(), feed);
    });

    /** A deployment that has its first pair, and how to add the others to it. */
    async function withHelper() {
      const made = await setup();
      const { context, options, account } = made;
      await deploy(context('deploy.json'), options);
      await deployDemoHelper(context('deploy.json'), options.path);
      const first = readDeployment(options.path);
      const before = await transactions(account.address);
      const sent = async () => (await transactions(account.address)) - before;
      const add = (journal = 'deploy.json', client = publicClient, count?: number) =>
        deployDemoPairs(context(journal, undefined, client), options.path, count);
      return { ...made, first, sent, add };
    }

    void it('adds the missing demo pairs up to six, once, each helper on its own price, and says the cost', async () => {
      const { first, options, sent, add, lines } = await withHelper();
      // Asked for fewer first, so that the others are added to what there is.
      const [one] = await add('deploy.json', publicClient, 2);
      const pairs = await add();
      assert.equal(pairs.length, 5);
      assert.deepEqual(pairs[0], one);
      assert.deepEqual(readDeployment(options.path), { ...first, demoPairs: pairs });
      assert.equal(await check(readFileSync(options.path, 'utf8'), { parser: 'json', printWidth: 120 }), true);
      assert.equal(new Set([first.publicDemoFeed, ...pairs.map(({ feed }) => feed)]).size, 6);
      for (const { feed, helper } of pairs) {
        const contract = await viem.getContractAt('DemoHelper', helper);
        assert.deepEqual(
          [await contract.read.quietCover(), await contract.read.feed(), await contract.read.token()],
          [first.quietCover, feed, getAddress(first.token ?? '0x')],
        );
        assert.equal(await (await viem.getContractAt('PublicDemoFeed', feed)).read.droppedUntil(), 0n);
      }
      assert.match(lines.at(-1) ?? '', /5 further demo pairs, 0\.\d+ BNB/);

      assert.equal(await sent(), 10);
      for (const journal of ['deploy.json', 'other.json']) assert.deepEqual(await add(journal), pairs);
      // Stopped before they were recorded: the same ones are found again.
      writeFileSync(options.path, JSON.stringify(first));
      assert.deepEqual(await add(), pairs);
      assert.equal(await sent(), 10);
    });

    void it('goes on with a demo pair where a stopped run left it, without deploying anything twice', async () => {
      const { first, options, sent, add } = await withHelper();
      /** Loses the connection once `count` transactions are mined, before the last one is seen to have left a contract. */
      const dyingAfter = (count: number) => ({
        ...publicClient,
        getCode: async (args: Parameters<typeof publicClient.getCode>[0]) => {
          if ((await sent()) >= count) throw new Error('connection lost');
          return publicClient.getCode(args);
        },
      });
      for (const [count, recorded] of [
        [1, 0],
        [2, 0],
        [3, 1],
      ]) {
        await assert.rejects(add('deploy.json', dyingAfter(count)), /connection lost/);
        assert.equal(await sent(), count);
        assert.equal(readDeployment(options.path).demoPairs?.length ?? 0, recorded);
      }
      const pairs = await add();
      assert.equal(await sent(), 10);
      assert.deepEqual(readDeployment(options.path), { ...first, demoPairs: pairs });
    });

    void it('adds no demo pair to a file without the first one, or with one that is something else', async () => {
      const { first, options, sent, add } = await withHelper();
      const { publicDemoFeed: feed = '0x', demoHelper: helper = '0x' } = first;
      const other = await viem.deployContract('PublicDemoFeed');
      for (const [change, reason] of [
        [{ demoHelper: undefined }, /demo-helper first/],
        [{ publicDemoFeed: undefined }, /demo-helper first/],
        [{ demoHelper: first.quietCover }, /helper of demo pair 1 .* is not the contract expected/],
        [{ demoPairs: [{ feed: first.quietCover, helper }] }, /feed of demo pair 2 .* is not the contract expected/],
        // Made for another price.
        [{ demoPairs: [{ feed: other.address, helper }] }, /helper of demo pair 2 .* is not the contract expected/],
        [{ demoPairs: [{ feed, helper }] }, /twice/],
      ] as const) {
        writeFileSync(options.path, JSON.stringify({ ...first, ...change }));
        await assert.rejects(add(), reason);
      }
      assert.equal(await sent(), 0);
    });

    void it('drops the demo pairs with the QuietCover they were made for, and deploys the next ones', async () => {
      const made = await upgrading();
      const { context, options, lines } = made;
      const add = () => deployDemoPairs(context('deploy.json'), options.path, 2);
      await deployDemoHelper(context('deploy.json'), options.path);
      const before = await add();

      checkUpgraded(await deploy(context('deploy.json'), { ...options, demo: null }), made);
      await deployDemoHelper(context('deploy.json'), options.path);
      const [after] = await add();
      assert.notEqual(after.helper, before[0].helper);
      // The cost is that of the new pair alone.
      const ofPairs = context('deploy.json')
        .sender.entries()
        .filter(({ name }) => name.startsWith('deploy demo pair 2 '));
      assert.equal(ofPairs.length, 4);
      const cost = ofPairs.slice(2).reduce((sum, { costWei = '0' }) => sum + BigInt(costWei), 0n);
      assert.equal(lines.at(-1), `1 further demo pairs, ${formatEther(cost)} BNB by this journal`);
      const helper = await viem.getContractAt('DemoHelper', after.helper);
      assert.equal(await helper.read.quietCover(), readDeployment(options.path).quietCover);
    });

    void it('creates no round on a stale price, and keeps what it deployed', async () => {
      const { context, options, chainlink, account } = await setup();
      await chainlink.write.set([99_920_000n, BigInt((await chainTime()) - 27 * 3600)]);

      await assert.rejects(deploy(context('deploy.json'), options), /Chainlink price is not usable/);
      const { quietCover, liveRound } = readDeployment(options.path);
      assert.ok(quietCover);
      assert.equal(liveRound, undefined);

      await chainlink.write.set([99_920_000n, BigInt(await chainTime())]);
      const sent = await transactions(account.address);
      await deploy(context('deploy.json'), options);
      // Only the two rounds: nothing is deployed a second time.
      assert.equal((await transactions(account.address)) - sent, 2);
    });
  });

  void it('deploys into a folder that does not exist yet', async () => {
    const { context, options, folder } = await setup();
    const path = join(folder, 'deployments', '97.json');

    const deployment = await deploy(context('deploy.json'), { ...options, path });
    assert.equal(readDeployment(path).quietCover, deployment.quietCover);
  });

  /**
   * A node that lags once after each receipt: the next read answers from the block before it, and a
   * request for the receipt's own block is refused. The public BSC testnet node does this.
   */
  function laggingClient(): typeof publicClient {
    let behind: bigint | undefined;
    type Read<A, R> = (args: A) => Promise<R>;
    const stale = <A extends { blockNumber?: bigint }, R>(read: Read<A, R>): Read<A, R> => {
      return (args) => {
        const head = behind;
        behind = undefined;
        if (head === undefined) return read(args);
        if (args.blockNumber !== undefined && args.blockNumber > head) {
          return Promise.reject(new Error('header not found'));
        }
        return read({ ...args, blockNumber: head, blockTag: undefined });
      };
    };
    const seen = <A, R extends { blockNumber: bigint }>(read: Read<A, R>): Read<A, R> => {
      return async (args) => {
        const receipt = await read(args);
        behind = receipt.blockNumber - 1n;
        return receipt;
      };
    };
    return {
      ...publicClient,
      getTransactionReceipt: seen(publicClient.getTransactionReceipt),
      waitForTransactionReceipt: seen(publicClient.waitForTransactionReceipt),
      readContract: stale(publicClient.readContract as never),
      getCode: stale(publicClient.getCode),
      getBalance: stale(publicClient.getBalance),
    };
  }

  void it('deploys, keeps and rehearses on a node that serves stale state after a receipt', async () => {
    const made = await setup();
    const client = laggingClient();
    const context = (journal: string) => {
      const sender = createSender({
        publicClient: client,
        chainId: CHAIN,
        cap: parseEther('5'),
        journalPath: join(made.folder, journal),
      });
      return { ...made.context(journal), publicClient: client, sender };
    };
    const deployment = await deploy(context('deploy.json'), made.options);
    const keysFile = join(made.folder, 'keys.json');
    const report = await rehearse({
      ...context('rehearsal.json'),
      zama,
      deployment,
      keysFile,
      reportPath: join(made.folder, 'report.json'),
      sleep,
    });
    assert.equal(report.rounds.length, 2);
    // Nothing was sent twice: each name of a step appears once, apart from repeated readings.
    const names = report.steps
      .filter((step) => step.hash && !/^(fund:|observe|set demo price|wrap|mint|approve)/.test(step.name))
      .map((step) => step.name);
    assert.deepEqual(names, [...new Set(names)]);
  });

  void it('refuses a recorded address that holds some other contract', async () => {
    const { context, options, account } = await setup();
    const first = await deploy(context('deploy.json'), options);
    const sent = await transactions(account.address);

    for (const key of ['quietCover', 'chainlinkSource', 'publicDemoFeed'] as const) {
      writeFileSync(options.path, JSON.stringify({ ...first, [key]: first.demoFeed }));
      await assert.rejects(deploy(context('deploy.json'), options), new RegExp(`${key} .* is not the contract`));
    }
    assert.equal(await transactions(account.address), sent);
  });

  void describe('keeper', async () => {
    const users = (await viem.getWalletClients()).slice(1, 7).map((wallet) => wallet.account.address);

    /** A deployment whose demo round, round 1, has 3 buyers and 3 investors. */
    async function keeping() {
      const made = await setup();
      const deployment = await deploy(made.context('deploy.json'), made.options);
      const token = await viem.getContractAt('TestWrapper', made.token.address);
      const cover = await viem.getContractAt('QuietCover', deployment.quietCover);
      for (const [i, user] of users.entries()) {
        await made.underlying.write.mint([user, 1_000n * UNIT]);
        await made.underlying.write.approve([token.address, 1_000n * UNIT], { account: user });
        await token.write.wrap([user, 1_000n * UNIT], { account: user });
        await token.write.setOperator([cover.address, 2 ** 48 - 1], { account: user });
        await joinRound(cover, 1n, user, i < 3, 100n * UNIT);
      }
      const keeper: KeeperContext = { ...made.context('keeper.json'), cover: cover.address, zama };
      const phase = async (id: bigint) => (await readRound(keeper, id)).phase;
      return { ...made, deployment, keeper, phase };
    }

    /** Runs the keeper until round `id` reaches `wanted`, for at most an hour of chain time. */
    async function keepUntil(keeper: KeeperContext, id: bigint, wanted: number) {
      const end = (await chainTime()) + 3600;
      let done = false;
      await runKeeper(keeper, {
        pollSeconds: 10,
        sleep: async (seconds) => {
          await increaseTime(seconds);
          done = (await readRound(keeper, id)).phase === wanted || (await chainTime()) > end;
        },
        stop: () => done,
      });
      assert.equal((await readRound(keeper, id)).phase, wanted);
    }

    async function drop({ publicDemoFeed }: { publicDemoFeed?: Address }) {
      assert.ok(publicDemoFeed);
      const feed = await viem.getContractAt('PublicDemoFeed', publicDemoFeed);
      await feed.write.drop();
    }

    void it('takes a demo round to settled, through a price drop and a failing decryption', async () => {
      const { keeper, deployment, phase, lines } = await keeping();
      let failures = 2;
      keeper.zama = {
        ...zama,
        publicDecryptBool: (handle) =>
          failures-- > 0 ? Promise.reject(new Error('relayer is down')) : zama.publicDecryptBool(handle),
      };
      await keepUntil(keeper, 1n, PHASE.active);
      assert.ok(lines.some((line) => line.includes('relayer is down')));

      await drop(deployment);
      await keepUntil(keeper, 1n, PHASE.settled);
      const { triggered } = await readRound(keeper, 1n);
      assert.equal(triggered, true);
      // The live round is still open for joining.
      assert.equal(await phase(0n), PHASE.joining);
    });

    void it('closes a full round at once if its terms say so, long before the cutoff', async () => {
      const { keeper, phase, account } = await keeping();
      const cover = await viem.getContractAt('QuietCover', keeper.cover);
      const [terms] = await cover.read.getRound([1n]);
      const now = await chainTime();
      const later = { ...terms, cutoff: now + 86_400, expiry: now + 2 * 86_400, maxParticipants: 6 };
      await cover.write.createRound([later], { account });
      await cover.write.createRound([{ ...later, closeWhenFull: false }], { account });
      for (const id of [2n, 3n]) {
        for (const user of users) await joinRound(cover, id, user, users.indexOf(user) < 3, 100n * UNIT);
      }

      await keepOnce(keeper);
      assert.deepEqual([await phase(2n), await phase(3n)], [PHASE.active, PHASE.joining]);
    });

    void it('serves other rounds while a decryption hangs', { timeout: 20_000 }, async () => {
      const { keeper, context, options, lines, phase } = await keeping();
      await createDemoRound(context('deploy.json'), options.path);
      await increaseTime(600);
      const cover = await viem.getContractAt('QuietCover', keeper.cover);
      keeper.decryptSeconds = 0.5;
      keeper.zama = {
        ...zama,
        publicDecryptBool: async (handle) =>
          handle === (await cover.read.enoughHandle([1n]))
            ? new Promise<never>(() => undefined)
            : zama.publicDecryptBool(handle),
      };
      // Round 2 has nobody in it, so finishing it cancels it.
      await keepUntil(keeper, 2n, PHASE.cancelled);

      assert.equal(await phase(1n), PHASE.closing);
      assert.ok(lines.some((line) => /round 1: .*no answer within 0.5 s/.test(line)));
    });

    void it('settles an expired round whose price source cannot be read', async () => {
      const { keeper, phase, account } = await keeping();
      const feed = await viem.deployContract('TestChainlinkFeed', [8]);
      await feed.write.set([99_920_000n, BigInt(await chainTime())]);
      const broken = await viem.deployContract('ChainlinkSource', [feed.address]);
      const cover = await viem.getContractAt('QuietCover', keeper.cover);
      const [terms] = await cover.read.getRound([1n]);
      const now = await chainTime();
      await cover.write.createRound([{ ...terms, cutoff: now + 600, expiry: now + 2400, sources: [broken.address] }], {
        account,
      });
      for (const user of users) await joinRound(cover, 2n, user, users.indexOf(user) < 3, 100n * UNIT);
      // Nothing is left at the feed's address: every read of the source reverts.
      await (await viem.getTestClient()).setCode({ address: feed.address, bytecode: '0x' });
      await keepUntil(keeper, 2n, PHASE.active);
      assert.equal((await readRound(keeper, 2n)).lastReading, 0);

      await increaseTime(2400);
      await keeperTick(keeper);
      await keepUntil(keeper, 2n, PHASE.settled);
      assert.equal(await phase(2n), PHASE.settled);
    });

    void it('says once when a price stops being usable, and once when it is usable again', async () => {
      const { keeper, deployment, chainlink, lines, account } = await keeping();
      const cover = await viem.getContractAt('QuietCover', keeper.cover);
      const [terms] = await cover.read.getRound([1n]);
      const now = await chainTime();
      const sources = [deployment.chainlinkSource];
      await cover.write.createRound([{ ...terms, cutoff: now + 600, expiry: now + 90_000, sources, maxAges: [100] }], {
        account,
      });
      for (const user of users) await joinRound(cover, 2n, user, users.indexOf(user) < 3, 100n * UNIT);
      await chainlink.write.set([99_920_000n, BigInt(await chainTime())]);
      await keepUntil(keeper, 2n, PHASE.active);
      const about = () => lines.filter((line) => line.startsWith('round 2: price'));

      const memory = newMemory();
      await increaseTime(200);
      await keeperTick(keeper, memory);
      await keeperTick(keeper, memory);
      assert.deepEqual(about(), ['round 2: price is stale or unreadable, so no readings are taken']);
      await chainlink.write.set([99_920_000n, BigInt(await chainTime())]);
      await keeperTick(keeper, memory);
      await keeperTick(keeper, memory);
      assert.equal(about().at(-1), 'round 2: price is usable again');
      assert.equal(about().length, 2);
    });

    void it('logs the short form of an error, without the request behind it', async () => {
      const { keeper, lines } = await keeping();
      await increaseTime(600);
      const error = Object.assign(new Error('failed at https://rpc.example/secret-key'), {
        shortMessage: 'HTTP request failed.',
      });
      keeper.zama = { ...zama, publicDecryptBool: () => Promise.reject(error) };
      await keeperTick(keeper);
      await keeperTick(keeper);
      assert.ok(lines.includes('round 1: HTTP request failed.'));
      assert.ok(!lines.some((line) => line.includes('secret-key')));
    });

    void it('does everything due in one pass, then nothing more', async () => {
      const { keeper, account, phase } = await keeping();
      await increaseTime(600);
      const sent = await transactions(account.address);

      // Close, finish and the first reading of round 1.
      await keepOnce(keeper);
      assert.equal(await phase(1n), PHASE.active);
      assert.notEqual((await readRound(keeper, 1n)).lastReading, 0);
      assert.equal((await transactions(account.address)) - sent, 3);
      await keepOnce(keeper);
      assert.equal((await transactions(account.address)) - sent, 3);
    });

    void it('fails after one pass in which some round could not be served, having served the rest', async () => {
      const { keeper, context, options, phase, lines } = await keeping();
      await createDemoRound(context('deploy.json'), options.path);
      await increaseTime(600);
      const cover = await viem.getContractAt('QuietCover', keeper.cover);
      keeper.zama = {
        ...zama,
        publicDecryptBool: async (handle) => {
          if (handle === (await cover.read.enoughHandle([1n]))) throw new Error('relayer is down');
          return zama.publicDecryptBool(handle);
        },
      };

      await assert.rejects(keepOnce(keeper), /round 1/);
      assert.deepEqual([await phase(1n), await phase(2n)], [PHASE.closing, PHASE.cancelled]);
      assert.ok(lines.some((line) => line === 'round 1: relayer is down'));
    });

    void it('does not send an action again while it is pending', async () => {
      const { keeper, account, options } = await keeping();
      keeper.sender = createSender({
        publicClient,
        chainId: CHAIN,
        cap: parseEther('5'),
        journalPath: `${options.path}.pending`,
        receiptTimeout: 500,
        log: keeper.log,
      });
      await increaseTime(600);
      const testClient = await viem.getTestClient();
      const sent = await transactions(account.address);
      await testClient.setAutomine(false);
      try {
        await testClient.mine({ blocks: 1 });
        await keeperTick(keeper);
        await keeperTick(keeper);
        const pending = await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' });
        assert.equal(pending - sent, 1);
        await testClient.mine({ blocks: 1 });
      } finally {
        await testClient.setAutomine(true);
      }
      await keeperTick(keeper);
      assert.equal((await readRound(keeper, 1n)).phase, PHASE.active);
      assert.equal((await transactions(account.address)) - sent, 2);
    });
  });

  void describe('rehearsal', () => {
    async function prepared() {
      const made = await setup();
      const deployment = await deploy(made.context('deploy.json'), made.options);
      const keysFile = join(made.folder, 'keys.json');
      const reportPath = join(made.folder, 'report.json');
      const run = (
        encryption: typeof zama = zama,
        wait: (seconds: number) => Promise<void> = sleep,
        decryptSeconds?: number,
      ) =>
        rehearse({
          decryptSeconds,
          ...made.context('rehearsal.json'),
          zama: encryption,
          deployment,
          keysFile,
          reportPath,
          sleep: wait,
        });
      const confirmed = () =>
        (readJson(join(made.folder, 'rehearsal.json')) as { log: { name: string; hash?: string }[] }).log;
      return { ...made, deployment, keysFile, reportPath, run, confirmed };
    }

    /** Asserts a payout in units is what Task 6 worked out in whole tokens, less rounding. */
    function about(actual: string, ideal: bigint, base: bigint) {
      const short = ideal * UNIT - BigInt(actual);
      assert.ok(short >= 0n && short <= (base * UNIT) / 16_384n + 1n, `${actual} for ${String(ideal)}`);
    }

    function checkReport(report: Report) {
      assert.deepEqual(
        report.rounds.map((round) => round.triggered),
        [true, false],
      );
      const capital = [5_000n, 3_000n, 2_000n];
      // Exact for the triggered round. The other keeps 2^-19 of precision: exactly, 5,010 and so on.
      const triggeredShares = [4_510n, 2_706n, 1_804n].map((value) => value * UNIT);
      const untriggeredShares = [5_009_994_506n, 3_005_996_704n, 2_003_997_802n];
      for (const [r, invested] of [triggeredShares, untriggeredShares].entries()) {
        const [a, b, c, d, e, f, short] = report.rounds[r].participants;
        const covered = r === 0 ? [500n, 300n, 200n] : [0n, 0n, 0n];
        for (const [i, buyer] of [a, b, c].entries()) about(buyer.payout, covered[i], [500n, 300n, 200n][i]);
        for (const [i, investor] of [d, e, f].entries()) {
          if (r === 1) assert.equal(investor.payout, String(invested[i]));
          else about(investor.payout, invested[i] / UNIT, capital[i]);
        }
        assert.deepEqual([short.paid, short.payout], ['0', '0']);
        assert.equal(short.balanceAfter, short.balanceBefore);
        for (const participant of report.rounds[r].participants) {
          const change = BigInt(participant.balanceAfter) - BigInt(participant.balanceBefore);
          assert.equal(String(change), participant.payout);
        }
      }
    }

    void it('runs both rounds, matches the clear model, repeats nothing and returns the money', async (t) => {
      const { run, keysFile, reportPath, context, account, deployment } = await prepared();
      const report = await run();

      checkReport(report);
      assert.deepEqual(JSON.parse(readFileSync(reportPath, 'utf8')), JSON.parse(JSON.stringify(report)));
      assert.equal(statSync(keysFile).mode & 0o777, 0o600);
      for (const step of report.steps) assert.ok(step.seconds >= 0);
      const gas = report.steps.reduce((sum, step) => sum + BigInt(step.gasUsed ?? 0), 0n);
      t.diagnostic(`rehearsal: ${String(gas)} gas in ${String(report.steps.filter((s) => s.hash).length)} txs`);
      for (const step of report.steps.filter((s) => s.hash)) t.diagnostic(`${step.name}: ${step.gasUsed ?? ''}`);

      // The demo price is left at the peg.
      const feed = await viem.getContractAt('DemoPriceFeed', deployment.demoFeed);
      assert.equal((await feed.read.read())[0], 100_000_000n);

      const sent = await transactions(account.address);
      await run();
      assert.equal(await transactions(account.address), sent);

      const participants = loadParticipants(keysFile).map((p) => p.account.address);
      await sweep({ ...context('rehearsal.json'), keysFile });
      for (const address of participants) assert.equal(await publicClient.getBalance({ address }), 0n);
    });

    void it('resumes after failures without paying for any step twice', async () => {
      const clean = await prepared();
      await clean.run();
      const names = (entries: { name: string; hash?: string }[]) =>
        entries.flatMap((entry) => (entry.hash && !entry.name.startsWith('fund:') ? [entry.name] : [])).length;

      const broken = await prepared();
      const failAt = new Set([4, 25, 60, 90]);
      let calls = 0;
      const failing = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => {
        return (...args: A) => (failAt.has(++calls) ? Promise.reject(new Error('connection lost')) : call(...args));
      };
      const flaky: typeof zama = {
        encryptJoin: failing((...args: Parameters<typeof zama.encryptJoin>) => zama.encryptJoin(...args)),
        decrypt64: failing((...args: Parameters<typeof zama.decrypt64>) => zama.decrypt64(...args)),
        publicDecryptBool: (handle) => zama.publicDecryptBool(handle),
      };
      let failures = 0;
      for (;;) {
        try {
          checkReport(await broken.run(flaky));
          break;
        } catch (error) {
          assert.match(String(error), /connection lost/);
          failures++;
        }
      }
      assert.equal(failures, failAt.size);
      // The same number of paid steps as a run that never failed.
      assert.equal(names(broken.confirmed()), names(clean.confirmed()));
    });

    void it('closes its triggered round early, as soon as it is full', async () => {
      const { run, deployment } = await prepared();
      const report = await run();
      const cover = await viem.getContractAt('QuietCover', deployment.quietCover);
      const id = BigInt(report.rounds[0].id);
      const [terms] = await cover.read.getRound([id]);
      assert.deepEqual([terms.closeWhenFull, terms.maxParticipants], [true, 7]);
      const close = report.steps.find((step) => step.name === `close round ${String(id)} of ${cover.address}`);
      const receipt = await publicClient.getTransactionReceipt({ hash: close?.hash ?? '0x' });
      const { timestamp } = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
      assert.ok(Number(timestamp) < terms.cutoff - 60, `${String(timestamp)} against ${String(terms.cutoff)}`);
    });

    void it('joins at the peg again after a run that stopped with the demo price low', async () => {
      const { run, deployment, account } = await prepared();
      let calls = 0;
      await assert.rejects(
        run({
          ...zama,
          encryptJoin: (...args) =>
            ++calls === 3 ? Promise.reject(new Error('connection lost')) : zama.encryptJoin(...args),
        }),
        /connection lost/,
      );
      const feed = await viem.getContractAt('DemoPriceFeed', deployment.demoFeed);
      await feed.write.setPrice([90_000_000n], { account });

      checkReport(await run());
    });

    void it('opens a new round when joining closed before everyone had joined', async () => {
      const { run } = await prepared();
      let calls = 0;
      await assert.rejects(
        run({
          ...zama,
          encryptJoin: (...args) =>
            ++calls === 3 ? Promise.reject(new Error('connection lost')) : zama.encryptJoin(...args),
        }),
        /connection lost/,
      );
      await increaseTime(3600);

      const report = await run();
      checkReport(report);
      // Rounds 0 and 1 are the deployment's, round 2 was abandoned.
      assert.deepEqual(
        report.rounds.map((round) => round.id),
        [3, 4],
      );
    });

    void it('opens a new round after one that should have triggered ran out', async () => {
      const made = await prepared();
      const cover = await viem.getContractAt('QuietCover', made.deployment.quietCover);
      // The run stops while the first rehearsal round, round 2, is active.
      await assert.rejects(
        made.run(zama, async (seconds) => {
          if ((await cover.read.getRound([2n]))[1] === PHASE.active) throw new Error('outage');
          await increaseTime(seconds);
        }),
        /outage/,
      );
      await increaseTime(3600);
      await assert.rejects(made.run(), /not as planned/);

      const report = await made.run();
      checkReport(report);
      assert.deepEqual(
        report.rounds.map((round) => round.id),
        [3, 4],
      );
    });

    void it('refuses a journal that belongs to another deployment', async () => {
      const first = await prepared();
      await first.run();
      // Deployed again, with the same keys file and journal.
      const path = join(first.folder, 'again.json');
      const other = await deploy(first.context('deploy-again.json'), { ...first.options, path });
      const sent = await transactions(first.account.address);

      await assert.rejects(
        rehearse({
          ...first.context('rehearsal.json'),
          zama,
          deployment: other,
          keysFile: first.keysFile,
          reportPath: first.reportPath,
          sleep,
        }),
        /journal .* belongs to QuietCover/,
      );
      assert.equal(await transactions(first.account.address), sent);
    });

    void it('stops at once when the spending cap is reached, instead of retrying', async () => {
      const { run } = await prepared();
      let calls = 0;
      const capped = () => (calls++, Promise.reject(new SpendCapError('over MAX_SPEND_BNB')));

      await assert.rejects(run({ ...zama, publicDecryptBool: capped }), /MAX_SPEND_BNB/);
      assert.equal(calls, 1);
    });

    void it('opens a new round when only the underfunded wallet missed the cutoff', async () => {
      const { run } = await prepared();
      let calls = 0;
      await assert.rejects(
        run({
          ...zama,
          encryptJoin: (...args) =>
            ++calls === 7 ? Promise.reject(new Error('connection lost')) : zama.encryptJoin(...args),
        }),
        /connection lost/,
      );
      await increaseTime(3600);

      checkReport(await run());
    });

    void it('asks again when a decryption is refused just after a receipt', async () => {
      const made = await prepared();
      const refused = new Set<string>();
      const lagging: typeof zama = {
        ...zama,
        decrypt64: async (handle, contract, account) => {
          if (!refused.has(handle)) {
            refused.add(handle);
            throw Object.assign(new Error('not allowed yet'), { name: 'AclUserDecryptionError' });
          }
          return zama.decrypt64(handle, contract, account);
        },
      };
      checkReport(await made.run(lagging));
    });

    void it('asks again when a decryption gives no answer', { timeout: 30_000 }, async () => {
      const made = await prepared();
      const hung = new Set<string>();
      const silent: typeof zama = {
        ...zama,
        decrypt64: (handle, contract, account) => {
          if (hung.size < 2 && !hung.has(handle)) {
            hung.add(handle);
            return new Promise<never>(() => undefined);
          }
          return zama.decrypt64(handle, contract, account);
        },
      };
      checkReport(await made.run(silent, sleep, 0.5));
      assert.equal(hung.size, 2);
    });

    void it('never quotes what a damaged keys file holds', async () => {
      const { folder } = await setup();
      const keysFile = join(folder, 'keys.json');
      const key = generatePrivateKey();
      const damaged = [`["${key}",`, key, JSON.stringify(Array(7).fill(`${key}00`)), JSON.stringify([key])];
      for (const content of damaged) {
        writeFileSync(keysFile, content, { mode: 0o600 });
        assert.throws(
          () => loadParticipants(keysFile),
          (error: Error) => error.message === `${keysFile} does not hold 7 keys` && error.cause === undefined,
        );
      }
    });

    void it('stops when joining moved a balance by anything but the charge', async () => {
      const made = await prepared();
      const cover = await viem.getContractAt('QuietCover', made.deployment.quietCover);
      // As if the token took one unit too many from the first wallet that joined.
      const overcharged: typeof zama = {
        ...zama,
        decrypt64: async (handle, contract, account) => {
          const value = await zama.decrypt64(handle, contract, account);
          const count = await cover.read.roundCount();
          const joined = count > 2n && (await cover.read.getPosition([2n, account.address]))[3];
          return contract === made.token.address && joined ? value - 1n : value;
        },
      };
      await assert.rejects(made.run(overcharged), /was charged 10000001, not 10000000/);
    });

    void it('refuses a keys file that others may read', async () => {
      const { folder } = await setup();
      const keysFile = join(folder, 'keys.json');
      loadParticipants(keysFile);
      chmodSync(keysFile, 0o640);
      assert.throws(() => loadParticipants(keysFile), /chmod 600/);
    });

    void it('checks payouts against the money paid in and against fixed figures', async () => {
      const { folder } = await setup();
      const participants = loadParticipants(join(folder, 'keys.json'));
      const paid = [10n, 6n, 4n, 5000n, 3000n, 2000n, 0n].map((value) => value * UNIT);
      const right = [500n, 300n, 200n, 4510n, 2706n, 1804n, 0n].map((value) => value * UNIT);

      checkPayouts(participants, true, paid, right);
      const tooMuch = right.map((value, i) => (i === 3 ? value + 100n * UNIT : value));
      assert.throws(() => {
        checkPayouts(participants, true, paid, tooMuch);
      }, /more than was paid in/);
      const shifted = right.map((value, i) => value + (i === 3 ? -UNIT : i === 4 ? UNIT : 0n));
      assert.throws(() => {
        checkPayouts(participants, true, paid, shifted);
      }, /expected about/);

      // Untriggered, an investor may be short by one part in 2^19 of the deposit, not one in 2^14.
      const earned = [0n, 0n, 0n, 5_009_994_506n, 3_005_996_704n, 2_003_997_802n, 0n];
      checkPayouts(participants, false, paid, earned);
      const coarse = [0n, 0n, 0n, 5_009_765_625n, 3_005_859_375n, 2_003_906_250n, 0n];
      assert.throws(() => {
        checkPayouts(participants, false, paid, coarse);
      }, /expected about/);
    });

    void it('keeps the generated keys out of the repository', () => {
      assert.throws(() => loadParticipants(join(process.cwd(), 'keys.json')), /outside the repository/);
      assert.throws(() => loadParticipants('keys.json'), /outside the repository/);
    });
  });

  void it('writes the deployment file the way prettier wants it, however many demo rounds there are', async () => {
    const { context, options } = await setup();
    await deploy(context('deploy.json'), options);
    const formatted = () => check(readFileSync(options.path, 'utf8'), { parser: 'json', printWidth: 120 });
    assert.equal(await formatted(), true);

    // Enough earlier rounds that the list needs more than one line.
    const file = readJson(options.path) as object;
    writeFileSync(options.path, JSON.stringify({ ...file, demoRounds: Array.from({ length: 60 }, (_, i) => i) }));
    await createDemoRound(context('deploy.json'), options.path);
    assert.equal(await formatted(), true);
  });

  void it('cancels a stuck round only when asked', async () => {
    const { context, options } = await setup();
    const deployment = await deploy(context('deploy.json'), options);
    const keeper = { ...context('keeper.json'), cover: deployment.quietCover };
    const phase = async () => (await readRound(keeper, 1n)).phase;

    await assert.rejects(cancelStuck(keeper, 1n));
    await increaseTime(8 * 24 * 3600);
    // The keeper closes such a round, and never cancels it by itself.
    assert.equal(await phase(), PHASE.joining);
    await cancelStuck(keeper, 1n);
    assert.equal(await phase(), PHASE.cancelled);
  });
});
