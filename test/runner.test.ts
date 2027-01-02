import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { getAddress, parseEther, zeroAddress, type Address, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { createSender, readJson } from '../scripts/chain.ts';
import { deploy, type Deployment } from '../scripts/deploy.ts';
import { PHASE, readRound } from '../scripts/keeper.ts';
import {
  addressesOf,
  checkSeed,
  confirmationCode,
  giveBack,
  GUEST_PAYER,
  handOver,
  runnerKeys,
  runRounds,
  spendingCap,
  withKeys,
  writeKeys,
} from '../scripts/runner.ts';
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

  void it('refuses a seed made of runs along the keyboard, alphabet or digits, or of a block twice', () => {
    const block = 'kq3v9Zr1tUaXw7Lm2Np5Sd8Fg0Hj4C';
    const guessable = [
      'qwertyuiopasdfghjklzxcvbnmQWERTYUIOPASDFGH',
      'abcdefghijklmnopqrstuvwxyz0123456789ABCD',
      '9876543210zyxwvutsrqponmlkjihgfedcba!@#$%^&*()',
      '1qaz2wsx3edc4rfv5tgb6yhn7ujm!QAZ@WSX#EDC$RFV',
      `${block}${block}`,
      `${block.slice(0, 20)}-x-${block.slice(0, 20)}`,
    ];
    for (const seed of guessable) {
      assert.throws(
        () => checkSeed(seed),
        (error: Error) => error.message.includes('RUNNER_SEED') && !error.message.includes(seed.slice(0, 8)),
        seed,
      );
    }
    // What a password manager makes is taken, every time.
    for (let i = 0; i < 1000; i++) checkSeed(randomBytes(45).toString('base64'));
  });

  void it('derives an owner and seven wallets from the seed, and shows seven addresses only', () => {
    const keys = runnerKeys(SEED);
    assert.deepEqual(runnerKeys(SEED), keys);
    assert.equal(new Set([keys.owner, ...keys.wallets]).size, 8);
    assert.ok(!runnerKeys(`${SEED}x`).wallets.includes(keys.wallets[0]));
    // Slow on purpose, through scrypt: a guess costs far more than one HMAC.
    const before = performance.now();
    runnerKeys(SEED);
    assert.ok(performance.now() - before > 200);

    const lines = addressesOf(keys);
    const address = (key: `0x${string}`) => privateKeyToAccount(key).address;
    assert.equal(lines.length, 7);
    assert.ok(lines[0].includes(`${address(keys.owner)} (hand-over code ${confirmationCode(address(keys.owner))})`));
    for (const [i, key] of keys.wallets.slice(0, 6).entries()) {
      assert.ok(lines[i + 1].endsWith(address(key)));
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

  void it('removes the keys file when the run ends, also after an error', async () => {
    const path = join((await localChain()).folder, 'keys', 'keys.json');
    const keys = runnerKeys(SEED);
    const there = await withKeys(path, keys, () => Promise.resolve(existsSync(path)));
    assert.ok(there);
    assert.ok(!existsSync(path));
    await assert.rejects(
      withKeys(path, keys, () => Promise.reject(new Error('stopped'))),
      /stopped/,
    );
    assert.ok(!existsSync(path));
  });

  /** Addresses that may never be given the contract, and why each is refused. */
  function refused(deployment: Deployment, ...also: Address[]): [string, RegExp][] {
    const rehearsal = readJson(fileURLToPath(new URL('../docs/rehearsal.json', import.meta.url))) as {
      rounds: { participants: { address: Address }[] }[];
    };
    const known = rehearsal.rounds[0].participants[0].address;
    return [
      ['', /checksum/],
      [known.toLowerCase(), /checksum/],
      [zeroAddress, /refused/],
      [known, /refused/],
      [getAddress(deployment.quietCover), /refused/],
      [getAddress(deployment.token), /has code/],
      ...also.map((address): [string, RegExp] => [address, /refused/]),
    ];
  }

  /** A deployment with six rounds filled by the deployer's wallets, and a runner with nothing. */
  async function prepared() {
    const made = await localChain();
    const deployment = await deploy(made.context('deploy.json'), made.options);
    const theirs = { ...made.context('theirs.json'), zama, deployment, secret: SECRET };
    await maintain({ ...theirs, keysFile: join(made.folder, 'theirs-keys.json'), wanted: 6 });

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
      deployer: made.account,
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
    assert.equal(await made.count(), 8n);
  });

  void it('takes over without a journal: counts the rounds there are, serves them and opens more', async () => {
    const made = await prepared();
    await made.own();
    await made.fund();
    assert.equal((statSync(made.keysFile).mode & 0o777).toString(8), '600');

    const sent = await transactions(made.account.address);
    // Rounds 2 to 7, filled by other wallets, each have a free place.
    await runRounds(made.options());
    assert.equal(await transactions(made.account.address), sent);

    await made.visit(2n);
    await runRounds(made.options());
    assert.equal(await made.count(), 9n);
    assert.equal(await made.phase(2n), PHASE.joining);
    const [, , participants] = await made.cover.read.getRound([8n]);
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
    const drawn = [2n, 3n, 4n, 5n, 6n, 7n, 8n].flatMap((id) => visitorAmounts(SECRET, CHAIN, made.cover.address, id));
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
    assert.equal(await made.count(), 9n);

    await made.visit(3n);
    rmSync(made.journalPath);
    await runRounds(made.options({ daily: 1 }));
    assert.equal(await made.count(), 9n);
    assert.match(made.lines.join('\n'), /::warning::1 visitor rounds in the last 24 hours/);
  });

  void it('opens more than 8 rounds a day, and stops at 24', async () => {
    const made = await prepared();
    await made.own();
    await made.fund();
    // Six were opened by others. A free place is taken in all six that are open, three times.
    for (const first of [2n, 8n, 14n]) {
      for (let id = first; id < first + 6n; id++) await made.visit(id);
      await runRounds(made.options());
    }
    assert.equal(await made.count(), 26n);
    assert.doesNotMatch(made.lines.join('\n'), /in the last 24 hours/);
    await made.visit(20n);
    await runRounds(made.options());
    assert.equal(await made.count(), 26n);
    assert.match(made.lines.join('\n'), /::warning::24 visitor rounds in the last 24 hours/);
  });

  void it('warns when its wallet or that of the guests runs low, and changes nothing else', async () => {
    const made = await prepared();
    await made.own();
    const low = parseEther('0.02');
    const payer = (value: bigint) => testClient.setBalance({ address: GUEST_PAYER, value });
    const warnings = async (client?: PublicClient) => {
      made.lines.length = 0;
      await runRounds(made.options({}, client));
      return made.lines.filter((line) => line.startsWith('::warning::'));
    };
    await made.fund(low);
    await payer(low);
    assert.deepEqual(await warnings(), []);

    await payer(low - 1n);
    const [guests, ...none] = await warnings();
    assert.ok(guests.includes(GUEST_PAYER) && guests.includes('0.019999999999999999'));
    assert.deepEqual(none, []);

    await made.fund(low - 1n);
    await payer(low);
    const sent = await transactions(made.account.address);
    const [own, ...more] = await warnings();
    assert.ok(own.includes(made.account.address));
    assert.deepEqual(more, []);
    assert.equal(await transactions(made.account.address), sent);

    // A wallet that cannot be looked at stops nothing either.
    await made.fund();
    const silent = {
      ...publicClient,
      getBalance: (asked: { address: Address }) =>
        asked.address === GUEST_PAYER ? Promise.reject(new Error('no answer')) : publicClient.getBalance(asked),
    };
    assert.deepEqual(await warnings(silent as PublicClient), []);
  });

  void it('fails, once it has owned the contract, if it loses the contract or all its money', async () => {
    const made = await prepared();
    await made.own();
    await made.fund();
    await runRounds(made.options());
    await made.fund(0n);
    await assert.rejects(runRounds(made.options()), /has no money left/);

    await made.fund();
    const taker = wallets[0].account.address;
    await testClient.impersonateAccount({ address: made.account.address });
    await made.cover.write.transferOwnership([taker], { account: made.account.address });
    await testClient.stopImpersonatingAccount({ address: made.account.address });
    await assert.rejects(runRounds(made.options()), /no longer owns/);
  });

  void it('gives the contract back, and takes it again if handed over again', async () => {
    const made = await prepared();
    await made.own();
    await made.fund();
    await runRounds(made.options());
    const deployer = getAddress(made.deployer.address);
    const own = made.keys.wallets.map((key) => privateKeyToAccount(key).address);
    const back = (to: string) => giveBack(made.options(), made.deployment, to, own);

    for (const [to, why] of refused(made.deployment, own[0], made.account.address)) {
      await assert.rejects(back(to), why, to);
    }
    await back(deployer);
    assert.equal(getAddress(await made.cover.read.owner()), deployer);
    // Given back on purpose, so the schedule is quiet again and does not fail.
    await runRounds(made.options());
    assert.match(made.lines.at(-1) ?? '', /nothing to do/);
    await assert.rejects(back(deployer), /does not own/);
    await made.own();
    await runRounds(made.options());
    await back(deployer);
    assert.equal(getAddress(await made.cover.read.owner()), deployer);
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
    const run = (to: string = runner, code = confirmationCode(runner)) =>
      handOver(made.context('deploy.json'), deployment, to, parseEther('0.1'), code);

    const before = await transactions(made.account.address);
    for (const [to, why] of refused(deployment)) await assert.rejects(run(to, confirmationCode(to)), why, to);
    // Another address than the one the run printed.
    await assert.rejects(run(getAddress(stranger)), /code/);
    await assert.rejects(run(runner, ''), /code/);
    assert.equal(await transactions(made.account.address), before);

    await run();
    const sent = await transactions(made.account.address);
    await run();
    assert.equal(await transactions(made.account.address), sent);
    const cover = await viem.getContractAt('QuietCover', deployment.quietCover);
    assert.equal(getAddress(await cover.read.owner()), runner);
    assert.equal(await publicClient.getBalance({ address: runner }), parseEther('0.1'));
  });

  void it('has a workflow that gives the seed to one step only, on the default branch', () => {
    const workflow = readFileSync(new URL('../.github/workflows/rounds.yml', import.meta.url), 'utf8');
    assert.equal(workflow.match(/secrets\./g)?.length, 1);
    assert.ok(!workflow.includes('pull_request'));
    assert.ok(!workflow.includes('push:'));
    assert.match(workflow, /contents: read/);
    // The address to give the contract to is typed by hand: it reaches the script as data only.
    assert.match(workflow, /TO: \$\{\{ inputs\.to \}\}/);
    assert.ok(!/run:.*inputs/.test(workflow));
    assert.match(workflow, /cancel-in-progress: false/);
    assert.match(workflow, /github\.repository == 'Snatcher27\/quietcover' && github\.ref == 'refs\/heads\/main'/);
    // Every action by its commit, and only the journal is kept: the keys are written elsewhere.
    for (const [, ref] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
    const kept = [...workflow.matchAll(/path: (.*)/g)].map(([, path]) => path);
    assert.deepEqual([...new Set(kept)], ['${{ runner.temp }}/quietcover-journal']);
  });
});
