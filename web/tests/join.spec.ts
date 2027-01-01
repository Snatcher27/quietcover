import { expect, test, type Page } from '@playwright/test';
import { decodeFunctionData, decodeFunctionResult, encodeFunctionResult, multicall3Abi, type Hex } from 'viem';

import { quietCoverAbi } from '../src/lib/abi.ts';
import { tokenAbi } from '../src/lib/tokenAbi.ts';
import { chain, hasJoined, joinAs, newAccount, openRound, passTime, prepare, timeLeft } from './local/chain.ts';
import { DEPLOYMENT, RPC_URLS } from './local/network.ts';
import { breakReads, expectKeptWhileRetrying, isWalletRead } from './local/unread.ts';
import { addWallet } from './local/wallet.ts';

const go = (page: Page, id: number) => page.goto(`/#/join/${String(id)}`);
const button = (page: Page, name: string | RegExp) => page.getByRole('main').getByRole('button', { name });
const heading = (page: Page, name: string) => page.getByRole('heading', { name });

async function choose(page: Page, side: 'Buy protection' | 'Invest', amount: string) {
  await page.getByRole('radio', { name: side }).check();
  await page.getByLabel(/^How much (protection|to invest)/).fill(amount);
}

/** What the browser has noted of a transaction under way. */
const note = (page: Page) =>
  page.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith('quietcover'))?.[1] as string | null);

/** Makes the browser forget it, once the note is complete and will not be written again. */
async function forget(page: Page) {
  await expect.poll(() => note(page)).toContain('nonce');
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith('quietcover')) localStorage.removeItem(key);
  });
}

const lastTransaction = async () => (await chain.getBlock({ includeTransactions: true })).transactions[0]!;

// Every test starts from the same chain, with all its accounts unused.
let fresh: Hex;
test.beforeEach(async () => {
  fresh = await chain.snapshot();
});
test.afterEach(async () => {
  await chain.revert({ id: fresh });
});

test('someone with an empty wallet gets test money, gives permission, and buys cover', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await addWallet(page, account, { connected: false });
  await page.goto('/#/rounds');
  await page.getByRole('link', { name: `Join round ${String(id)}` }).click();

  // Everything can be worked out before connecting.
  await choose(page, 'Buy protection', '1000');
  const outcomes = page.locator('.outcomes');
  await expect(outcomes).toContainText('You pay now20');
  await expect(outcomes).toContainText('you get1,000');
  await expect(outcomes).toContainText('Your money is locked until this round ends.');
  await expect(outcomes).toContainText(
    'If buyers ask for more than investors can pay, you get only a part of it. What you paid for the rest comes back at the end.',
  );
  await button(page, 'Connect wallet').click();
  await page.getByRole('button', { name: 'Test wallet' }).click();

  await expect(heading(page, 'Get private test money')).toBeVisible();
  await page.getByRole('radio', { name: '100', exact: true }).check();
  await button(page, 'Get 100 test USDC').click();
  await button(page, 'Allow 100').click();
  await button(page, 'Make 100 private').click();

  await expect(heading(page, 'Let QuietCover collect your payment')).toBeVisible();
  await button(page, 'Allow for one hour').click();
  await button(page, `Seal and join round ${String(id)}`).click();

  await expect(heading(page, 'Your join is in. Did the payment go through?')).toBeVisible();
  expect(await hasJoined(id, account)).toBe(true);
  await button(page, 'Check my position').click();
  await expect(page.getByRole('status')).toContainText(['You asked for 1,000 of protection and paid 20.']);
});

test('each step has its name, and its button is on the first screen of a small laptop', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const account = await newAccount();
  const id = await openRound();
  await addWallet(page, account, { connected: false });
  await go(page, id);
  const step = async (name: string, act: string | RegExp) => {
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await page.evaluate(() => {
      scrollTo(0, 0);
    });
    await expect(button(page, act)).toBeInViewport({ ratio: 1 });
    await button(page, act).click();
  };
  await step('Step 1 of 4: connect a wallet', 'Connect wallet');
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await step('Step 2 of 4: get private money', /^Get [\d,]+ test USDC$/);
  await step('Step 2 of 4: get private money', /^Allow [\d,]+$/);
  await step('Step 2 of 4: get private money', /^Make [\d,]+ private$/);
  await step('Step 3 of 4: give permission', 'Allow for one hour');
  await step('Step 4 of 4: seal and join', `Seal and join round ${String(id)}`);
});

test('buying and investing send transactions that look the same, and nothing about the choice is kept', async ({
  page,
}) => {
  const id = await openRound();
  const sent = [];
  const written: string[] = [];
  page.on('console', (message) => written.push(message.text()));
  const buyer = await newAccount();
  await prepare(buyer, 5_000n);
  const investor = await newAccount();
  await prepare(investor, 5_000n);
  const wallet = await addWallet(page, buyer);
  await go(page, id);
  for (const [account, side, amount] of [
    [buyer, 'Buy protection', '4321.5'],
    [investor, 'Invest', '4321.5'],
  ] as const) {
    if (account === investor) await wallet.switchTo(account);
    await choose(page, side, amount);
    await button(page, /^Seal and join/).click();
    await expect(heading(page, 'Your join is in. Did the payment go through?')).toBeVisible();
    sent.push(await lastTransaction());
  }

  const shapes = sent.map(({ to, gas, value, input, type }) => {
    const { functionName, args } = decodeFunctionData({ abi: quietCoverAbi, data: input });
    return { to, gas, value, type, functionName, round: args[0], length: input.length };
  });
  expect(shapes[0]).toEqual(shapes[1]);
  expect(shapes[0]).toMatchObject({ to: DEPLOYMENT.quietCover.toLowerCase(), functionName: 'join', round: BigInt(id) });

  await button(page, 'Check my position').click();
  await expect(page.getByText('You invested 4,321.5.')).toBeVisible();
  const kept = await page.evaluate(async () => {
    const all: unknown[] = [
      location.href,
      document.title,
      Object.entries(localStorage),
      Object.entries(sessionStorage),
    ];
    for (const { name } of await indexedDB.databases()) {
      const database = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open(name!);
        request.onsuccess = () => {
          resolve(request.result);
        };
      });
      for (const store of database.objectStoreNames) {
        const request = database.transaction(store).objectStore(store).getAll();
        all.push(
          await new Promise(
            (resolve) =>
              (request.onsuccess = () => {
                resolve(request.result);
              }),
          ),
        );
      }
    }
    return JSON.stringify(all, (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value));
  });
  // Nor what could open the amounts again without the wallet.
  expect(kept).not.toMatch(/privateKey|permit|signature/i);
  for (const text of [kept, ...written]) expect(text).not.toMatch(/4,?321|\bbuy\b|\binvest\b/i);
});

test('a refused signature is not an error, and the same step can be tried again', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  const wallet = await addWallet(page, account);
  await go(page, id);

  await expect(heading(page, 'Let QuietCover collect your payment')).toBeVisible();
  await wallet.refuse('eth_sendTransaction', 'eth_signTypedData_v4');
  await button(page, 'Allow for one hour').click();
  await expect(page.getByText('You said no in your wallet, so nothing was sent.')).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);

  await wallet.refuse('eth_signTypedData_v4');
  await button(page, 'Allow for one hour').click();
  await button(page, 'Show it').click();
  await expect(page.getByText('You said no in your wallet, so it stays sealed.')).toBeVisible();

  await wallet.refuse('eth_sendTransaction');
  await choose(page, 'Invest', '50');
  await button(page, /^Seal and join/).click();
  await expect(page.getByText('You said no in your wallet, so nothing was sent.')).toBeVisible();
  // What was typed is still there.
  await expect(page.getByLabel('How much to invest')).toHaveValue('50');
  expect(await hasJoined(id, account)).toBe(false);

  await wallet.refuse();
  await button(page, /^Seal and join/).click();
  await expect(heading(page, 'Your join is in. Did the payment go through?')).toBeVisible();
});

test('a reload while a permission or a join is waiting never leads to doing it twice', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  const wallet = await addWallet(page, account);
  await go(page, id);
  await expect(button(page, 'Allow for one hour')).toBeVisible();

  await chain.setAutomine(false);
  try {
    await button(page, 'Allow for one hour').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await expect(button(page, 'Allow for one hour')).toBeDisabled();
    await chain.mine({ blocks: 1 });

    await choose(page, 'Buy protection', '100');
    await button(page, /^Seal and join/).click();
    await expect(page.getByText('Waiting for the network. This usually')).toBeVisible();
    // Even in a browser that has forgotten what it sent.
    await forget(page);
    await page.reload();
    await expect(heading(page, 'Your wallet is still busy')).toBeVisible();
    await expect(button(page, /^Seal and join/)).toHaveCount(0);
    await chain.mine({ blocks: 1 });
    await expect(heading(page, 'Your join is in. Did the payment go through?')).toBeVisible();
    expect(await wallet.asked()).toEqual([]);
  } finally {
    await chain.setAutomine(true);
  }
});

test('a browser that refuses to store anything does not hide a transaction that was sent', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  await addWallet(page, account);
  await page.addInitScript(() => {
    // Both are called with the right `this` below.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const { getItem, setItem } = Storage.prototype;
    const refuse = (key: string) => {
      if (key.startsWith('quietcover')) throw new DOMException('Storage is off', 'SecurityError');
    };
    Storage.prototype.getItem = function (key) {
      refuse(key);
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      refuse(key);
      setItem.call(this, key, value);
    };
  });
  await go(page, id);
  await button(page, 'Allow for one hour').click();
  await expect(button(page, /^Seal and join/)).toBeVisible();
  await expect(page.getByText('Nothing was sent')).toHaveCount(0);
});

test('joining with too little money charges nothing, and says so', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n);
  await addWallet(page, account);
  await go(page, id);
  await choose(page, 'Invest', '500');

  // Without looking, it can be sent, and the page warns first.
  await expect(page.getByText('this wallet cannot join the same round again.')).toBeVisible();
  await button(page, /^Seal and join/).click();
  await button(page, 'Check my position').click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'Nothing was charged and you are not in this round.',
  );

  // Once the balance is known, the next round stops it in time.
  const next = await openRound();
  await go(page, next);
  await page.reload();
  await choose(page, 'Invest', '500');
  await button(page, 'Show it').click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('You would pay 500, and you have 100.');
  await expect(button(page, /^Seal and join/)).toHaveCount(0);
  await page.getByLabel('How much to invest').fill('100');
  await expect(button(page, /^Seal and join/)).toBeEnabled();
});

test('joining that closes while the choice is being sealed asks for nothing', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n);
  const wallet = await addWallet(page, account);
  await go(page, id);
  await choose(page, 'Buy protection', '100');
  await page.evaluate(() => {
    Object.assign(window, { sealing: new Promise((resolve) => Object.assign(window, { finishSealing: resolve })) });
  });
  await button(page, /^Seal and join/).click();
  await expect(page.locator('.todo [aria-current]')).toHaveText('Sealing in your browser');
  await expect(page.getByLabel('How much protection')).toBeDisabled();

  await passTime(2 * 3_600);
  await page.evaluate(() => {
    (window as unknown as { finishSealing: () => void }).finishSealing();
  });
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Nothing was sent, and your side');
  // An earlier join may have been sent, and this message does not know of it.
  await expect(page.getByRole('main').getByRole('alert')).not.toContainText(/nothing was charged/i);
  // By now Zama's network has the sealed choice.
  await expect(page.getByRole('main').getByRole('alert')).toContainText('never left this page unsealed');
  await expect(heading(page, 'This round takes no more joins')).toBeVisible();
  await expect(page.getByText('This wallet has not joined it, and nothing was charged.')).toBeVisible();
  expect(await wallet.asked()).toEqual([]);
  expect(await hasJoined(id, account)).toBe(false);
});

test('sealing that ends a moment before joining closes does not ask the wallet', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n);
  const wallet = await addWallet(page, account);
  await go(page, id);
  await choose(page, 'Buy protection', '100');
  await page.evaluate(() => {
    Object.assign(window, { sealing: new Promise((resolve) => Object.assign(window, { finishSealing: resolve })) });
  });
  await button(page, /^Seal and join/).click();
  await expect(page.locator('.todo [aria-current]')).toHaveText('Sealing in your browser');
  await passTime((await timeLeft(id)) - 4);
  await page.evaluate(() => {
    (window as unknown as { finishSealing: () => void }).finishSealing();
  });
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Joining closes in a few seconds');
  expect(await wallet.asked()).toEqual([]);
});

test('once joining is closed, nobody is told that they did not join unless that is known', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n);
  await addWallet(page, account, { connected: false });
  await go(page, id);
  await choose(page, 'Invest', '100');
  await button(page, 'Connect wallet').click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await chain.setAutomine(false);
  try {
    await button(page, /^Seal and join/).click();
    await expect(page.getByText('Waiting for the network. This usually')).toBeVisible();
    // The join is waiting, unknown to this browser, as the round fills up or closes.
    await forget(page);
    await page.reload();
    await expect(heading(page, 'Your wallet is still busy')).toBeVisible();
    // The page counts down by itself, so its clock is enough for it to see the round close.
    await page.clock.setFixedTime(Date.now() + 3 * 3_600_000);
    await expect(heading(page, 'This round takes no more joins')).toBeVisible();
    await expect(heading(page, 'Your wallet is still busy')).toBeVisible();
    await expect(page.getByText('has not joined it')).toHaveCount(0);
    await page.clock.setSystemTime(Date.now());
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await expect(heading(page, 'Your join is in. Did the payment go through?')).toBeVisible();

  await passTime(2 * 3_600);
  await page.reload();
  await page.getByRole('button', { name: /^Your wallet/ }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(heading(page, 'This round takes no more joins')).toBeVisible();
  await expect(page.getByText('has not joined it')).toHaveCount(0);
  await button(page, 'Connect wallet').click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(heading(page, 'Your join is in. Did the payment go through?')).toBeVisible();
});

test('a transaction that the network dropped can be given up and done again', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  await addWallet(page, account);
  await go(page, id);
  await chain.setAutomine(false);
  try {
    await button(page, 'Allow for one hour').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await expect.poll(() => note(page)).toContain('nonce');
    const { hash } = JSON.parse((await note(page))!) as { hash: Hex };
    await chain.dropTransaction({ hash });
    await expect.poll(() => note(page)).toContain('missingSince');
    await page.clock.install({ time: Date.now() + 61_000 });
    await page.reload();
    await button(page, 'Stop waiting').click();
  } finally {
    await chain.setAutomine(true);
  }
  await button(page, 'Allow for one hour').click();
  await expect(button(page, /^Seal and join/)).toBeVisible();
});

test('a wallet that fails after sending is not taken for one that sent nothing', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  const wallet = await addWallet(page, account);
  await go(page, id);
  await expect(button(page, 'Allow for one hour')).toBeVisible();
  await wallet.breakDown();
  await chain.setAutomine(false);
  try {
    await button(page, 'Allow for one hour').click();
    await expect(heading(page, 'Your wallet is still busy')).toBeVisible();
    await expect(page.getByText(/nothing was sent/i)).toHaveCount(0);
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await expect(button(page, /^Seal and join/)).toBeVisible();
});

test('when the wallet cannot be read after sending, the page still says that something was sent', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  await addWallet(page, account);
  await go(page, id);
  await chain.setAutomine(false);
  try {
    await button(page, 'Allow for one hour').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    // Only the read of the wallet itself fails: it starts with its tBNB, getEthBalance.
    await page.route(RPC_URLS[0], (route) =>
      route.request().postData()?.includes('4d2301cc') ? route.abort() : route.continue(),
    );
    await page.reload();
    const notice = page.getByRole('main').getByRole('alert');
    await expect(notice).toContainText('Your last transaction was sent');
    await expect(notice.getByRole('link')).toHaveAttribute('href', /\/tx\/0x[0-9a-f]{64}$/);
    await expect(notice).not.toContainText('Nothing was sent');
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
});

test('trying again to read the wallet keeps the message and the focus, and then shows what is true by then', async ({
  page,
}) => {
  const account = await newAccount();
  const id = await openRound();
  await addWallet(page, account);
  const reads = await breakReads(page, isWalletRead);
  await go(page, id);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('balances could not be read');
  // Since then, the wallet has got its private money.
  await prepare(account, 100n, false);
  await expectKeptWhileRetrying(page, 'Your wallet’s balances could not be read', reads);
  await expect(button(page, 'Allow for one hour')).toBeVisible();
});

test('a balance from before the last transaction is not shown while the new one cannot be read', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await addWallet(page, account);
  await go(page, id);
  const ordinary = page.locator('.balances dd').first();
  await expect(ordinary).toHaveText('0');
  await page.getByRole('radio', { name: '100', exact: true }).check();
  const reads = await breakReads(page, isWalletRead);
  await button(page, 'Get 100 test USDC').click();
  const notice = page.getByRole('main').getByRole('alert').filter({ hasText: 'balances could not be read' });
  await expect(notice).toContainText('Your last transaction was sent, so do not send it again.');
  await expect(ordinary).toHaveCount(0);
  reads.hang();
  await notice.getByRole('button').press('Enter');
  await expect(notice.getByRole('button')).toHaveText('Trying again');
  await expect(notice).toBeVisible();
  await expect(ordinary).toHaveCount(0);
  reads.answer();
  await expect(ordinary).toHaveText('100');
  await expect(notice).toHaveCount(0);
});

test('a refused transaction is not described as one that must not be repeated', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n);
  await addWallet(page, account);
  await go(page, id);
  await choose(page, 'Invest', '100');
  await chain.setAutomine(false);
  try {
    await button(page, /^Seal and join/).click();
    await expect(page.getByText('Waiting for the network. This usually')).toBeVisible();
    await page.route(RPC_URLS[0], (route) =>
      route.request().postData()?.includes('4d2301cc') ? route.abort() : route.continue(),
    );
    // It is mined after joining has closed, so the contract refuses it.
    await passTime(3 * 3_600);
  } finally {
    await chain.setAutomine(true);
  }
  const notice = page.getByRole('main').getByRole('alert').filter({ hasText: 'balances could not be read' });
  await expect(notice).toContainText('Your last transaction did not go through');
  await expect(notice).not.toContainText('do not send it again');
  await expect(notice.getByRole('link')).toHaveAttribute('href', /\/tx\/0x[0-9a-f]{64}$/);
});

test('the doubt about a transaction ends once the chain shows that it went through', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  const wallet = await addWallet(page, account);
  await go(page, id);
  await expect(button(page, 'Allow for one hour')).toBeVisible();
  await wallet.breakDown();
  await chain.setAutomine(false);
  try {
    await button(page, 'Allow for one hour').click();
    await expect(heading(page, 'Your wallet is still busy')).toBeVisible();
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await expect(button(page, /^Seal and join/)).toBeVisible();
  await expect(page.getByText('It is not clear whether that was sent')).toHaveCount(0);
});

test('a tab that updates its own note leaves the note of another tab alone', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  await addWallet(page, account);
  await go(page, id);
  await chain.setAutomine(false);
  try {
    await button(page, 'Allow for one hour').click();
    await expect.poll(() => note(page)).toContain('nonce');
    const own = (await note(page))!;
    const { hash } = JSON.parse(own) as { hash: Hex };
    const others = own.replace(hash, `0x${'ab'.repeat(32)}`);
    await page.evaluate((text) => {
      const key = Object.keys(localStorage).find((one) => one.startsWith('quietcover'));
      localStorage.setItem(key!, text);
    }, others);
    // This tab now notes since when its own transaction is missing.
    await chain.dropTransaction({ hash });
    await page.waitForTimeout(5_000);
    expect(await note(page)).toBe(others);
  } finally {
    await chain.setAutomine(true);
  }
});

test('two tabs know of each other’s transaction', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  await addWallet(page, account);
  const other = await page.context().newPage();
  await addWallet(other, account);
  await go(page, id);
  await go(other, id);
  await expect(button(other, 'Allow for one hour')).toBeVisible();
  await chain.setAutomine(false);
  try {
    await button(page, 'Allow for one hour').click();
    await expect(other.getByText('Waiting for the network.')).toBeVisible();
    await expect(button(other, 'Allow for one hour')).toBeDisabled();
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await expect(button(page, /^Seal and join/)).toBeVisible();
  await expect(button(other, /^Seal and join/)).toBeVisible();
});

test('one signature opens amounts until the page is closed or reloaded', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n);
  const wallet = await addWallet(page, account);
  await go(page, id);
  await expect(page.getByText('Each wallet can join a round once, and the choice cannot be changed.')).toBeVisible();
  await button(page, 'Show it').click();
  await expect(page.locator('.balances')).toContainText('100');
  // The warning does not depend on whether the balance is known.
  await expect(page.getByText('Each wallet can join a round once, and the choice cannot be changed.')).toBeVisible();
  await choose(page, 'Buy protection', '100');
  await button(page, /^Seal and join/).click();
  await button(page, 'Check my position').click();
  await expect(heading(page, `You are in round ${String(id)}`)).toBeVisible();
  const signatures = async () => (await wallet.asked()).filter((method) => method.startsWith('eth_signTypedData'));
  expect(await signatures()).toHaveLength(1);
  await page.reload();
  await button(page, 'Check my position').click();
  await expect(heading(page, `You are in round ${String(id)}`)).toBeVisible();
  expect(await signatures()).toHaveLength(1);
});

test('switching account while sealing drops the join, the choice and every opened amount', async ({ page }) => {
  const id = await openRound();
  const first = await newAccount();
  await prepare(first, 777n);
  const second = await newAccount();
  await prepare(second, 100n);
  const wallet = await addWallet(page, first);
  await go(page, id);
  await button(page, 'Show it').click();
  await expect(page.locator('.balances')).toContainText('777');
  await choose(page, 'Buy protection', '100');
  await page.evaluate(() => {
    Object.assign(window, { sealing: new Promise((resolve) => Object.assign(window, { finishSealing: resolve })) });
  });
  await button(page, /^Seal and join/).click();
  await expect(page.locator('.todo [aria-current]')).toHaveText('Sealing in your browser');

  await wallet.switchTo(second);
  await expect(button(page, 'Show it')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('777');
  await expect(page.getByRole('radio', { name: 'Buy protection' })).not.toBeChecked();
  await page.evaluate(() => {
    (window as unknown as { finishSealing: () => void }).finishSealing();
  });
  await page.waitForTimeout(1_500);
  expect((await wallet.asked()).filter((method) => method === 'eth_sendTransaction')).toEqual([]);
  expect(await hasJoined(id, first)).toBe(false);
  expect(await hasJoined(id, second)).toBe(false);
});

/** When the permission just given ends, as the wallet was asked to set it. */
async function permissionEnd() {
  const { input } = await lastTransaction();
  const { args } = decodeFunctionData({ abi: tokenAbi, data: input });
  return Number(args[1]);
}
const secondsUntil = async (time: number) => time - Number((await chain.getBlock()).timestamp);

test('a permission about to end is asked for again', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  await addWallet(page, account);
  await go(page, id);
  await button(page, 'Allow for one hour').click();
  await expect(button(page, /^Seal and join/)).toBeVisible();
  const end = await permissionEnd();

  // BNB testnet's nodes can say whether it will still hold in a few minutes. The local one cannot, so this does.
  const askedFor: number[] = [];
  await page.route(RPC_URLS[0], async (route) => {
    const body = route.request().postDataJSON() as { method: string; params: [unknown, string, unknown, unknown] };
    const time = body.method === 'eth_call' && (body.params[3] as { time?: Hex } | undefined)?.time;
    if (!time) return route.continue();
    askedFor.push(Number(time));
    const response = await route.fetch({ postData: { ...body, params: body.params.slice(0, 2) } });
    const answer = (await response.json()) as { result: Hex };
    const results = decodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', data: answer.result });
    const holds = encodeFunctionResult({ abi: tokenAbi, functionName: 'isOperator', result: Number(time) <= end });
    const result = encodeFunctionResult({
      abi: multicall3Abi,
      functionName: 'aggregate3',
      // After the number and the time of the block.
      result: results.map((one, i) => (i === 2 ? { success: true, returnData: holds } : one)),
    });
    return route.fulfill({ json: { ...answer, result } });
  });
  await passTime((await secondsUntil(end)) - 600);
  await page.reload();
  await expect(button(page, /^Seal and join/)).toBeVisible();
  await passTime((await secondsUntil(end)) - 200);
  await page.reload();
  await expect(button(page, 'Allow for one hour')).toBeVisible();
  // It still holds at this moment.
  expect(await secondsUntil(end)).toBeGreaterThan(0);
  expect(askedFor.length).toBeGreaterThan(1);
});

test('a permission that has ended is asked for again, also by a node that knows only the present', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n, false);
  await addWallet(page, account);
  await go(page, id);
  await button(page, 'Allow for one hour').click();
  await expect(button(page, /^Seal and join/)).toBeVisible();
  // It holds up to and including the second in which it ends.
  await passTime((await secondsUntil(await permissionEnd())) + 1);
  await page.reload();
  await expect(button(page, 'Allow for one hour')).toBeVisible();
});

test('a wallet without tBNB is told how much it needs, and where to get it', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await chain.setBalance({ address: account, value: 0n });
  await addWallet(page, account);
  await go(page, id);
  const notice = page.getByRole('main').getByRole('alert');
  await expect(notice).toContainText('You need a little tBNB first');
  await expect(notice).toContainText('According to BNB Chain, the bot asks for no BNB on the main network.');
  await expect(notice).toContainText('The web faucet is a second way, but asks for 0.002 BNB there.');
  const links = notice.getByRole('link');
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAttribute('href', 'https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/');
  await expect(links.nth(1)).toHaveAttribute('href', 'https://www.bnbchain.org/en/testnet-faucet');
});

test('a join that is typed wrongly is explained, and the page fits a phone', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await prepare(account, 100n);
  await addWallet(page, account);
  await page.setViewportSize({ width: 320, height: 844 });
  await go(page, id);
  await button(page, /^Seal and join/).click();
  await expect(page.getByText('Choose whether to buy protection or invest.')).toBeVisible();
  await choose(page, 'Buy protection', '20000');
  await page.getByLabel('How much protection').blur();
  await expect(page.locator('.amount [role=alert]')).toContainText('10,000');
  const [content, view] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth] as const);
  expect(content).toBeLessThanOrEqual(view);
});

test('a round that does not exist says so', async ({ page }) => {
  await go(page, 999);
  await expect(page.getByRole('heading', { name: 'There is no such round' })).toBeVisible();
});

test('a join in one round is not announced on the page of another', async ({ page }) => {
  const account = await newAccount();
  const [first, second] = [await openRound(), await openRound()];
  await prepare(account, 100n);
  await addWallet(page, account);
  await go(page, first);
  await choose(page, 'Buy protection', '100');
  await button(page, /^Seal and join/).click();
  await expect(heading(page, 'Your join is in. Did the payment go through?')).toBeVisible();
  await go(page, second);
  await expect(page.getByLabel('How much protection').or(page.getByLabel('Buy protection')).first()).toBeVisible();
  await expect(page.getByText('Your join is on the chain.')).toHaveCount(0);
});

test('sealing for one round, and what went wrong with it, stay on that round’s page', async ({ page }) => {
  const account = await newAccount();
  const [first, second] = [await openRound(), await openRound()];
  await prepare(account, 100n);
  const wallet = await addWallet(page, account);
  await go(page, first);
  await choose(page, 'Buy protection', '100');
  await page.evaluate(() => {
    Object.assign(window, { sealing: new Promise((_, reject) => Object.assign(window, { fail: reject })) });
  });
  await button(page, /^Seal and join/).click();
  await expect(page.locator('.todo [aria-current]')).toHaveText('Sealing in your browser');
  await go(page, second);
  await expect(button(page, /^Seal and join/)).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { fail: (error: Error) => void }).fail(new Error('busy'));
  });
  await page.waitForTimeout(500);
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  expect(await wallet.asked()).toEqual([]);
});

test('in a round that only our own wallets have joined, that is said before joining', async ({ page }) => {
  const id = await openRound();
  await joinAs(await newAccount(), id, 'buy', 10n);
  await joinAs(await newAccount(), id, 'invest', 10n);
  await page.goto(`/#/join/${String(id)}`);
  await expect(page.getByRole('main')).toContainText('All 2 wallets in this round so far are ours.');
  await joinAs((await chain.getAddresses())[9]!, id, 'invest', 10n);
  await page.reload();
  await expect(heading(page, `Join round ${String(id)}`)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('main')).not.toContainText('are ours');
});
