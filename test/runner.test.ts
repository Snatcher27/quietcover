import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseEther, type Address, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { createSender } from '../scripts/chain.ts';
import { deploy } from '../scripts/deploy.ts';
import { PHASE, readRound } from '../scripts/keeper.ts';
import { addressesOf, checkSeed, handOver, runnerKeys, runRounds, spendingCap, writeKeys } from '../scripts/runner.ts';
import { maintain, visitorAmounts, type VisitorOptions } from '../scripts/visitor.ts';
import { increaseTime, join as joinRound, UNIT, viem, zama } from './helpers.js';
import { CHAIN, localChain } from './local.js';

const SEED = 'kq3v9Zr1tUaXw7Lm2Np5Sd8Fg0Hj4Cb6Ye1Ri3Oo';
const SECRET = `0x${'5e'.repeat(32)}` as const;
const DAY = 24 * 3600;

void describe('the runner on GitHub Actions', async function () {
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const wallets = await viem.getWalletClients();
  const stranger = wallets[1].account.address;
  const transactions = (address: Address) => publicClient.getTransactionCount({ address });

  void it('refuses a seed that is missing, short or repetitive, without quoting it', () => {
    for (const seed of [undefined, '', SEED.slice(0, 39), 'a'.repeat(60), 'abcdefghi'.repeat(6)]) {
      assert.throws(
        () => checkSeed(seed),
        (error: Error) => error.message.includes('RUNNER_SEED') && !(seed && error.message.includes(seed)),
      );
    }
    assert.equal(checkSeed(`  ${SEED}\n`), SEED);
  });

  void it('derives an owner and seven wallets from the seed, and shows seven addresses only', () => {
    const keys = runnerKeys(SEED);
    assert.deepEqual(runnerKeys(SEED), keys);
    assert.equal(new Set([keys.owner, ...keys.wallets]).size, 8);
    assert.ok(!runnerKeys(`${SEED}x`).wallets.includes(keys.wallets[0]));

    const lines = addressesOf(keys);
    const address = (key: `0x${string}`) => privateKeyToAccount(key).address;
    assert.equal(lines.length, 7);
    for (const [i, key] of [keys.owner, ...keys.wallets.slice(0, 6)].entries()) {
      assert.ok(lines[i].endsWith(address(key)));
    }
    const text = lines.join('\n');
    for (const key of [keys.owner, ...keys.wallets]) assert.ok(!text.includes(key.slice(2)));
  });

  void it('stays quiet on a schedule until the seed is set, and fails on a poor one', () => {
    const run = (seed: string) =>
      spawnSync(process.execPath, ['scripts/runner.ts', 'run'], {
        env: { PATH: process.env.PATH, RUNNER_SEED: seed },
        encoding: 'utf8',
      });
    const unset = run('');
    assert.deepEqual([unset.status, unset.stdout.includes('not set yet: nothing to do')], [0, true]);
    const poor = run('short');
    assert.equal(poor.status, 1);
    assert.ok(poor.stderr.includes('RUNNER_SEED') && !`${poor.stdout}${poor.stderr}`.includes('short'));
  });

  void it('caps a day, and all days together', () => {
    const cap = (spent: bigint, before: bigint) => spendingCap({ spent, before, total: 100n, daily: 10n });
    assert.equal(cap(0n, 0n), 10n);
    assert.equal(cap(57n, 50n), 60n);
    assert.equal(cap(95n, 95n), 100n);
  });

  /** A deployment with three rounds filled by the deployer's wallets, and a runner with nothing. */
  async function prepared() {
    const made = await localChain();
    const deployment = await deploy(made.context('deploy.json'), made.options);
    const theirs = { ...made.context('theirs.json'), zama, deployment, secret: SECRET };
    await maintain({ ...theirs, keysFile: join(made.folder, 'theirs-keys.json'), wanted: 3 });

    const keys = runnerKeys(SEED);
    const account = privateKeyToAccount(keys.owner);
    // Balances survive from one test to the next, as the keys are the same.
    await testClient.setBalance({ address: account.address, value: 0n });
    const keysFile = join(made.folder, 'runner', 'keys.json');
    writeKeys(keysFile, keys);
    const journalPath = join(made.folder, 'journal', 'journal.json');
    const lines: string[] = [];
    const log = (line: string) => void lines.push(line);
    /** Everything a run has, the journal read afresh, as on a new machine. */
    const options = (change: Partial<VisitorOptions> = {}, client: PublicClient = publicClient) => {
      const sender = createSender({ publicClient: client, chainId: CHAIN, cap: parseEther('1'), journalPath, log });
      return { account, publicClient: client, sender, log, zama, deployment, keysFile, secret: SECRET, ...change };
    };
    const cover = await viem.getContractAt('QuietCover', deployment.quietCover);
    const own = async () => {
      await cover.write.transferOwnership([account.address], { account: made.account });
    };
    const fund = (value = parseEther('1')) => testClient.setBalance({ address: account.address, value });
    const count = () => cover.read.roundCount();
    const visit = async (id: bigint) => {
      const token = await viem.getContractAt('TestWrapper', made.token.address);
      await token.write.setOperator([cover.address, 2 ** 48 - 1], { account: stranger });
      await joinRound(cover, id, stranger, true, UNIT);
    };
    const reader = () => ({ ...made.context('theirs.json'), cover: cover.address, zama });
    const phase = async (id: bigint) => (await readRound(reader(), id)).phase;
    return {
      ...made,
      deployment,
      keys,
      account,
      keysFile,
      journalPath,
      lines,
      options,
      cover,
      own,
      fund,
      count,
      visit,
      phase,
    };
  }

  void it('ends quietly until it owns the contract and has money', async () => {
    const made = await prepared();
    const sent = await transactions(made.account.address);
    await runRounds(made.options());
    assert.match(made.lines.at(-1) ?? '', /does not own.*nothing to do/);
    await made.fund();
    await runRounds(made.options());
    assert.match(made.lines.at(-1) ?? '', /does not own.*nothing to do/);
    await made.fund(0n);
    await made.own();
    await runRounds(made.options());
    assert.match(made.lines.at(-1) ?? '', /no money.*nothing to do/);
    assert.equal(await transactions(made.account.address), sent);
    assert.equal(await made.count(), 5n);
  });

  void it('takes over without a journal: counts the rounds there are, serves them and opens more', async () => {
    const made = await prepared();
    await made.own();
    await made.fund();
    assert.equal((statSync(made.keysFile).mode & 0o777).toString(8), '600');

    const sent = await transactions(made.account.address);
    // Rounds 2, 3 and 4, filled by other wallets, each have a free place.
    await runRounds(made.options());
    assert.equal(await transactions(made.account.address), sent);

    await made.visit(2n);
    await runRounds(made.options());
    assert.equal(await made.count(), 6n);
    assert.equal(await made.phase(2n), PHASE.joining);
    const [, , participants] = await made.cover.read.getRound([5n]);
    assert.equal(participants, 6);
    await increaseTime(600);
    await runRounds(made.options());
    assert.equal(await made.phase(2n), PHASE.active);

    // Nothing that is kept between runs is secret. Signed transactions are public once mined, so
    // the amounts are looked for outside them: the local chain, unlike Zama's, puts what a join
    // encrypts into its proof.
    const journal = readFileSync(made.journalPath, 'utf8').toLowerCase();
    const secrets = [SEED, SECRET.slice(2), made.keys.owner.slice(2), ...made.keys.wallets.map((key) => key.slice(2))];
    const logged = made.lines.join('\n').toLowerCase();
    for (const value of secrets) assert.ok(!`${journal}${logged}`.includes(value.toLowerCase()));
    const rest = JSON.stringify(JSON.parse(journal), (key, value: unknown) => (key === 'raw' ? undefined : value));
    const drawn = [2n, 3n, 4n, 5n].flatMap((id) => visitorAmounts(SECRET, CHAIN, made.cover.address, id));
    for (const value of [...drawn.map(String), ...drawn.map((amount) => amount.toString(16))]) {
      assert.ok(!rest.includes(value) && !logged.includes(value));
    }
  });

  void it('keeps to the daily limit when the journal is lost, and says so without failing', async () => {
    const made = await prepared();
    await made.own();
    await made.fund();
    await increaseTime(DAY);
    await made.visit(2n);
    await runRounds(made.options({ daily: 1 }));
    assert.equal(await made.count(), 6n);

    await made.visit(3n);
    rmSync(made.journalPath);
    await runRounds(made.options({ daily: 1 }));
    assert.equal(await made.count(), 6n);
    assert.match(made.lines.join('\n'), /::warning::1 visitor rounds in the last 24 hours/);
  });

  void it('goes on serving, and fails, when the balance cannot open another round', async () => {
    const made = await prepared();
    await made.own();
    await made.visit(2n);
    const price = 10n ** 10n;
    const steady = { ...publicClient, getGasPrice: () => Promise.resolve(price) };
    await made.fund(30_000_000n * price);
    await runRounds(made.options({}, steady)).catch(() => undefined);
    await increaseTime(600);
    await assert.rejects(runRounds(made.options({}, steady)), /the wallet holds.*no new visitor round/);
    assert.equal(await made.phase(2n), PHASE.active);
  });

  void it('is handed the contract and its money once, however often asked', async () => {
    const made = await localChain();
    const deployment = await deploy(made.context('deploy.json'), made.options);
    const runner = privateKeyToAccount(runnerKeys(`${SEED}-hand-over`).owner).address;
    const run = () => handOver(made.context('deploy.json'), deployment, runner, parseEther('0.1'));

    await run();
    const sent = await transactions(made.account.address);
    await run();
    assert.equal(await transactions(made.account.address), sent);
    const cover = await viem.getContractAt('QuietCover', deployment.quietCover);
    assert.equal((await cover.read.owner()).toLowerCase(), runner.toLowerCase());
    assert.equal(await publicClient.getBalance({ address: runner }), parseEther('0.1'));
  });

  void it('has a workflow that gives the seed to one step only, on the default branch', () => {
    const workflow = readFileSync(new URL('../.github/workflows/rounds.yml', import.meta.url), 'utf8');
    assert.equal(workflow.match(/secrets\./g)?.length, 1);
    assert.ok(!workflow.includes('pull_request'));
    assert.ok(!workflow.includes('push:'));
    assert.match(workflow, /contents: read/);
    assert.match(workflow, /cancel-in-progress: false/);
    assert.match(workflow, /github\.repository == 'Snatcher27\/quietcover' && github\.ref == 'refs\/heads\/main'/);
    // Every action by its commit, and only the journal is kept: the keys are written elsewhere.
    for (const [, ref] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
    const kept = [...workflow.matchAll(/path: (.*)/g)].map(([, path]) => path);
    assert.deepEqual([...new Set(kept)], ['${{ runner.temp }}/quietcover-journal']);
  });
});
