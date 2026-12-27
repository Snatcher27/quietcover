import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { chainNow, createSender, derivedSecret, loadAccount, spendCap } from '../scripts/chain.ts';
import { newAccount, viem } from './helpers.js';

const CHAIN = 31337;

void describe('sender', async function () {
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const received = () => publicClient.getBalance({ address: to });

  const dropPending = async () => {
    const [hash] = (await publicClient.getBlock({ blockTag: 'pending' })).transactions;
    await testClient.dropTransaction({ hash });
  };
  const journalPath = () => join(mkdtempSync(join(tmpdir(), 'quietcover-')), 'journal.json');
  const sender = (path: string | undefined, cap = parseEther('1'), chainId = CHAIN, client = publicClient) =>
    createSender({ publicClient: client, chainId, cap, journalPath: path, receiptTimeout: 1_000, replacedAfter: 3 });
  const steps = (path: string) => (JSON.parse(readFileSync(path, 'utf8')) as { steps: Record<string, unknown> }).steps;

  /** A node that does not have the receipt for the first `times` questions, as a lagging one. */
  function lagging(times: number): typeof publicClient {
    let left = times;
    const hidden = () => {
      const error = new Error('not found');
      error.name = 'TransactionReceiptNotFoundError';
      return Promise.reject(error);
    };
    return {
      ...publicClient,
      getTransactionReceipt: (args) => (left-- > 0 ? hidden() : publicClient.getTransactionReceipt(args)),
      waitForTransactionReceipt: (args) => (left-- > 0 ? hidden() : publicClient.waitForTransactionReceipt(args)),
    };
  }

  /** A node that refuses every broadcast. */
  const refusing = (): typeof publicClient => ({
    ...publicClient,
    request: ((args: { method: string }, options?: never) =>
      args.method === 'eth_sendRawTransaction'
        ? Promise.reject(new Error('transaction underpriced'))
        : publicClient.request(args as never, options)) as typeof publicClient.request,
  });

  /** Runs `work` while blocks keep arriving, as on a real chain. */
  async function whileMining<T>(work: () => Promise<T>): Promise<T> {
    const miner = setInterval(() => void testClient.mine({ blocks: 1 }), 100);
    try {
      return await work();
    } finally {
      clearInterval(miner);
    }
  }

  /** Leaves a payment called `pay` pending in the journal at `path`. */
  async function leavePending(path: string, account: Awaited<ReturnType<typeof newAccount>>, value: bigint) {
    await testClient.setAutomine(false);
    try {
      await assert.rejects(sender(path).send('pay', account, { to, value }));
    } finally {
      await testClient.setAutomine(true);
    }
  }

  void it('keeps a mined step whose receipt the node does not have yet', async () => {
    const account = await newAccount();
    const path = journalPath();
    const before = await received();
    await leavePending(path, account, 3n);
    await testClient.mine({ blocks: 1 });

    const late = sender(path, undefined, undefined, lagging(3));
    await whileMining(async () => {
      await late.recover();
      await late.send('pay', account, { to, value: 3n });
    });
    assert.equal((await received()) - before, 3n);
    assert.equal(await publicClient.getTransactionCount({ address: account.address }), 1);
  });

  void it('never drops or resends a confirmed step whose receipt is gone', async () => {
    const account = await newAccount();
    const path = journalPath();
    await sender(path).send('pay', account, { to, value: 3n });
    const before = await received();

    const pruned = sender(path, undefined, undefined, lagging(Infinity));
    await assert.rejects(pruned.send('pay', account, { to, value: 3n }), /no longer returns its receipt/);
    assert.ok('pay' in steps(path));
    assert.equal(await received(), before);
  });

  void it('keeps a pending step that a node refuses to take again', async () => {
    const account = await newAccount();
    const path = journalPath();
    const before = await received();
    await testClient.setAutomine(false);
    try {
      await assert.rejects(sender(path).send('pay', account, { to, value: 3n }));
      const spent = sender(path).spent();
      await dropPending();
      const again = sender(path, undefined, undefined, refusing());
      await assert.rejects(again.send('pay', account, { to, value: 3n }), /Nothing new was sent/);
      assert.equal(again.spent(), spent);
      assert.ok('pay' in steps(path));
    } finally {
      await testClient.setAutomine(true);
    }
    assert.equal(await received(), before);
  });

  void it('forgets a new step that the node refuses the first time', async () => {
    const account = await newAccount();
    const path = journalPath();
    const refused = sender(path, undefined, undefined, refusing());

    await assert.rejects(refused.send('pay', account, { to, value: 3n }), /underpriced/);
    assert.deepEqual(steps(path), {});
    assert.equal(refused.spent(), 0n);
  });

  void it('refuses to send on any chain but the expected one', async () => {
    const account = await newAccount();
    await assert.rejects(
      sender(undefined, parseEther('1'), 97).send('pay', account, { to, value: 1n }),
      /chain 97.*31337/,
    );
    assert.equal(await publicClient.getTransactionCount({ address: account.address }), 0);
  });

  void it('does not send a transaction that would fail', async () => {
    const account = await newAccount();
    const { address } = await viem.deployContract('DemoPriceFeed', ['not yours']);
    // setPrice(1), which only the owner may call.
    const data = `0x91b7f5ed${'1'.padStart(64, '0')}` as const;

    await assert.rejects(sender(undefined).send('price', account, { to: address, data }));
    assert.equal(await publicClient.getTransactionCount({ address: account.address }), 0);
  });

  void it('stops before the send that would pass the spending cap, counting what was spent', async () => {
    const account = await newAccount();
    const path = journalPath();
    const cap = parseEther('0.015');
    await sender(path, cap).send('first', account, { to, value: parseEther('0.01') });

    const before = await received();
    // A new sender on the same journal remembers the first payment.
    await assert.rejects(sender(path, cap).send('second', account, { to, value: parseEther('0.01') }), /MAX_SPEND_BNB/);
    assert.equal(await received(), before);
    assert.ok(sender(path, cap).spent() > parseEther('0.01'));
  });

  void it('counts the top-up of another account, not what that account then spends', async () => {
    const [payer, other] = [await newAccount(), await newAccount(0n)];
    const bounded = sender(journalPath());
    const before = await publicClient.getBalance({ address: payer.address });
    await bounded.send('pay', other, { to, value: 5n }, { payer });

    assert.equal(bounded.spent(), before - (await publicClient.getBalance({ address: payer.address })));
    assert.ok((await publicClient.getBalance({ address: other.address })) < parseEther('0.001'));
  });

  void it('does not repeat a confirmed step', async () => {
    const account = await newAccount();
    const path = journalPath();
    const first = await sender(path).send('pay', account, { to, value: 7n });
    const before = await received();
    const second = await sender(path).send('pay', account, { to, value: 7n });

    assert.equal(second.transactionHash, first.transactionHash);
    assert.equal(await received(), before);
  });

  void it('sends a repeatable step anew once it was confirmed, also by recovery', async () => {
    const account = await newAccount();
    const path = journalPath();
    const before = await received();
    const repeat = () => sender(path).send('pay', account, { to, value: 2n }, { repeat: true });
    await repeat();
    await repeat();
    await testClient.setAutomine(false);
    try {
      await assert.rejects(repeat());
      await dropPending();
    } finally {
      await testClient.setAutomine(true);
    }
    await sender(path).recover();
    await repeat();
    assert.equal((await received()) - before, 8n);
  });

  void it('waits for a pending step again instead of sending it twice', async () => {
    const account = await newAccount();
    const path = journalPath();
    const before = await received();
    await testClient.setAutomine(false);
    try {
      await assert.rejects(sender(path).send('pay', account, { to, value: 3n }));
      const { steps } = JSON.parse(readFileSync(path, 'utf8')) as { steps: Record<string, { hash: string }> };
      const { hash } = steps.pay;
      await assert.rejects(sender(path).send('pay', account, { to, value: 3n }));
      assert.equal(await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' }), 1);
      await testClient.mine({ blocks: 1 });
      const receipt = await sender(path).send('pay', account, { to, value: 3n });
      assert.equal(receipt.transactionHash, hash);
    } finally {
      await testClient.setAutomine(true);
    }
    assert.equal((await received()) - before, 3n);
  });

  void it('broadcasts a pending step again when recovering, before anything else is decided', async () => {
    const account = await newAccount();
    const path = journalPath();
    const before = await received();
    await testClient.setAutomine(false);
    try {
      await assert.rejects(sender(path).send('pay', account, { to, value: 4n }));
      await dropPending();
    } finally {
      await testClient.setAutomine(true);
    }
    await sender(path).recover();
    assert.equal((await received()) - before, 4n);
  });

  void it('sends again when the pending transaction was replaced', async () => {
    const account = await newAccount();
    const path = journalPath();
    const before = await received();
    await testClient.setAutomine(false);
    try {
      await assert.rejects(sender(path).send('pay', account, { to, value: 9n }));
      await testClient.dropTransaction({
        hash: (await publicClient.getBlock({ blockTag: 'pending' })).transactions[0],
      });
    } finally {
      await testClient.setAutomine(true);
    }
    // Another transaction takes the nonce.
    await sender(undefined).send('other', account, { to, value: 1n });
    await whileMining(() => sender(path).recover());
    await sender(path).send('pay', account, { to, value: 9n });
    assert.equal((await received()) - before, 10n);
  });

  void it('does not call a transaction unmined because the node could not be asked', async () => {
    const account = await newAccount();
    const path = journalPath();
    await testClient.setAutomine(false);
    try {
      await assert.rejects(sender(path).send('pay', account, { to, value: 9n }));
      await dropPending();
    } finally {
      await testClient.setAutomine(true);
    }
    await sender(undefined).send('other', account, { to, value: 1n });
    const broken = { ...publicClient, getTransaction: () => Promise.reject(new Error('connection lost')) };

    await assert.rejects(
      whileMining(() => sender(path, undefined, undefined, broken).recover()),
      /connection lost/,
    );
    assert.ok('pay' in steps(path));
  });

  void it('takes the time from a block no older than the last receipt', async () => {
    const account = await newAccount();
    const before = await publicClient.getBlockNumber({ cacheTime: 0 });
    await testClient.increaseTime({ seconds: 100 });
    let missing = 1;
    // A node whose latest block is old, and which at first does not have the block asked for.
    const client = {
      ...publicClient,
      getBlock: ((args?: { blockNumber?: bigint }) => {
        if (args?.blockNumber === undefined) return publicClient.getBlock({ blockNumber: before });
        if (missing-- > 0) {
          return Promise.reject(new Error(`Block at number "${String(args.blockNumber)}" could not be found.`));
        }
        return publicClient.getBlock({ blockNumber: args.blockNumber });
      }) as typeof publicClient.getBlock,
    };
    const made = sender(undefined, undefined, undefined, client);
    const receipt = await made.send('pay', account, { to, value: 1n });
    const { timestamp } = await publicClient.getBlock({ blockNumber: receipt.blockNumber });

    assert.equal(await chainNow({ publicClient: client, sender: made }), Number(timestamp));
  });

  void it('derives a secret of its own for each label from the key', () => {
    const env = { DEPLOYER_PRIVATE_KEY: generatePrivateKey() };
    const one = derivedSecret('one', env);
    assert.match(one, /^0x[0-9a-f]{64}$/);
    assert.equal(derivedSecret('one', env), one);
    assert.notEqual(derivedSecret('two', env), one);
    assert.notEqual(derivedSecret('one', { DEPLOYER_PRIVATE_KEY: generatePrivateKey() }), one);
    assert.ok(!env.DEPLOYER_PRIVATE_KEY.includes(one.slice(2)));
    assert.throws(() => derivedSecret('one', {}), /DEPLOYER_PRIVATE_KEY is not set/);
  });

  void it('needs DEPLOYER_PRIVATE_KEY and MAX_SPEND_BNB, and never repeats a bad key', () => {
    assert.throws(() => loadAccount({}), /^Error: DEPLOYER_PRIVATE_KEY is not set$/);
    assert.throws(() => spendCap({}), /MAX_SPEND_BNB is not set/);
    assert.throws(() => spendCap({ MAX_SPEND_BNB: 'all' }), /MAX_SPEND_BNB/);
    assert.equal(spendCap({ MAX_SPEND_BNB: '0.002' }), parseEther('0.002'));
    const bad = `0x${'ab'.repeat(31)}`;
    assert.throws(
      () => loadAccount({ DEPLOYER_PRIVATE_KEY: bad }),
      (error: Error) => error.message.includes('DEPLOYER_PRIVATE_KEY') && !error.message.includes('abab'),
    );
    const key = generatePrivateKey();
    assert.equal(loadAccount({ DEPLOYER_PRIVATE_KEY: key }).address, privateKeyToAccount(key).address);
  });
});
