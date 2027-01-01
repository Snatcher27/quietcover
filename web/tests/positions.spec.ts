import { expect, test, type Page } from '@playwright/test';
import type { Hex } from 'viem';

import { quietCoverAbi } from '../src/lib/abi.ts';
import {
  chain,
  endCover,
  fillRound,
  joinAs,
  newAccount,
  openRound,
  passTime,
  send,
  setPrice,
  startCover,
  timeLeft,
} from './local/chain.ts';
import { DEPLOYER, DEPLOYMENT, RPC_URLS } from './local/network.ts';
import { showDetails } from './local/details.ts';
import { breakReads, expectKeptWhileRetrying, isPositionsRead } from './local/unread.ts';
import { addWallet } from './local/wallet.ts';

const card = (page: Page, id: number) => page.getByRole('article', { name: new RegExp(`Round ${String(id)}\\b`) });
/** The column of a round's record that its owner sees. */
const mine = (page: Page, id: number) => card(page, id).locator('.compare td:nth-child(2)');
const main = (page: Page) => page.getByRole('main');
const button = (page: Page, name: string | RegExp) => main(page).getByRole('button', { name });
const openMine = async (page: Page) => {
  await button(page, 'Open my amounts').click();
  await expect(page.getByRole('heading', { name: 'Your amounts are open' })).toBeVisible();
};

/** Holds back one kind of answer from Zama's network until `release` is called. */
async function hold(page: Page, what: 'opening' | 'publicAnswer') {
  await page.evaluate((name) => {
    Object.assign(window, { [name]: new Promise((resolve) => Object.assign(window, { release: resolve })) });
  }, what);
  return () =>
    page.evaluate((name) => {
      (window as unknown as { release: () => void }).release();
      Object.assign(window, { [name]: undefined });
    }, what);
}

const { quietCover } = DEPLOYMENT;
const contract = { address: quietCover, abi: quietCoverAbi } as const;

// Every test starts from the same chain, with all its accounts unused.
let fresh: Hex;
test.beforeEach(async ({ page }) => {
  await showDetails(page);
  fresh = await chain.snapshot();
});
test.afterEach(async () => {
  await chain.revert({ id: fresh });
});

test('amounts stay sealed until their owner opens them, in every round, with one signature', async ({ page }) => {
  const written: string[] = [];
  page.on('console', (message) => written.push(message.text()));
  const account = await newAccount();
  const first = await openRound();
  await openRound();
  const third = await openRound();
  await joinAs(account, first, 'buy', 1234n);
  await joinAs(account, third, 'invest', 777n);
  const wallet = await addWallet(page, account);
  await page.goto('/#/positions');

  await expect(card(page, first)).toBeVisible();
  await expect(card(page, third)).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(mine(page, first).getByText('Sealed', { exact: true })).toHaveCount(3);
  await expect(main(page)).not.toContainText(/1,234|777|Buyer|Investor/);
  expect(await wallet.asked()).toEqual([]);

  await openMine(page);
  await expect(card(page, first)).toContainText('Your sideBuyer');
  await expect(card(page, first)).toContainText('Protection you asked for1,234');
  await expect(card(page, first)).toContainText('You paid24.68');
  await expect(card(page, first)).toContainText('Joining closes in');
  await expect(card(page, third)).toContainText('Your sideInvestor');
  await expect(card(page, third)).toContainText('You invested777');
  expect(await wallet.asked()).toHaveLength(1);

  // Nothing of it leaves the page.
  const kept = await page.evaluate(() =>
    JSON.stringify([location.href, document.title, Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  for (const text of [kept, ...written]) expect(text).not.toMatch(/1,?234|24\.?68|777/);
});

test('switching account or disconnecting clears what was opened, also while it is being opened', async ({ page }) => {
  const id = await openRound();
  const one = await newAccount();
  await joinAs(one, id, 'buy', 1234n);
  const other = await newAccount();
  await joinAs(other, id, 'invest', 4321n);
  const wallet = await addWallet(page, one);
  await page.goto('/#/positions');
  await openMine(page);
  await expect(card(page, id)).toContainText('1,234');

  // Notes whatever is on the page from the switch on, however briefly.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => seen.push(document.body.innerText)).observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  await wallet.switchTo(other);
  await expect(button(page, 'Open my amounts')).toBeVisible();
  await expect(mine(page, id).getByText('Sealed', { exact: true })).toHaveCount(3);
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen.length).toBeGreaterThan(0);
  // From the moment the new account is on show, nothing of the old one is.
  for (const text of seen) {
    if (text.includes(`${other.slice(0, 6)}…`)) expect(text).not.toMatch(/1,234|24\.68/);
  }

  // The second account's values are still on their way when the first comes back.
  const release = await hold(page, 'opening');
  await button(page, 'Open my amounts').click();
  await expect(page.getByText('Zama’s network is opening it, for you alone.')).toBeVisible();
  await wallet.switchTo(one);
  await expect(button(page, 'Open my amounts')).toBeVisible();
  await release();
  await page.waitForTimeout(1_000);
  await expect(main(page)).not.toContainText(/4,321|1,234/);

  await openMine(page);
  await page.getByRole('button', { name: /^Your wallet/ }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('heading', { name: 'Connect the wallet you joined with' })).toBeVisible();
  await expect(main(page)).not.toContainText('1,234');
});

test('a slow or failing opening shows progress and a way to try again', async ({ page }) => {
  const account = await newAccount();
  const id = await openRound();
  await joinAs(account, id, 'invest', 50n);
  await addWallet(page, account);
  await page.clock.install();
  await page.goto('/#/positions');
  await expect(button(page, 'Open my amounts')).toBeVisible();
  await hold(page, 'opening');
  await button(page, 'Open my amounts').click();
  await expect(page.getByText('This usually takes 15 to 25 seconds.')).toBeVisible();
  await expect(page.getByText('This is taking longer than usual')).toHaveCount(0);
  await page.clock.runFor(41_000);
  const notice = main(page).getByRole('alert');
  await expect(notice).toContainText('This is taking longer than usual');
  // The first request never answers. The second one does.
  await page.evaluate(() => Object.assign(window, { opening: undefined }));
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page, id)).toContainText('You invested50');
  await expect(main(page).getByRole('alert')).toHaveCount(0);

  // The page's clock has been moved on. The local network refuses a signature from later than its newest block.
  await passTime(60);
  await page.reload();
  await expect(button(page, 'Open my amounts')).toBeVisible();
  await page.evaluate(() => {
    const refused = Promise.reject(new Error('busy'));
    refused.catch(() => undefined);
    Object.assign(window, { opening: refused });
  });
  await button(page, 'Open my amounts').click();
  await expect(notice).toContainText('It is still sealed');
  await expect(notice).toContainText('Your money is not affected.');
  await page.evaluate(() => Object.assign(window, { opening: undefined }));
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page, id)).toContainText('You invested50');
});

test('after a payout a buyer and an investor collect, once, and see what they received', async ({ page }) => {
  const id = await openRound();
  const [buyer, , , investor] = await fillRound(id);
  await startCover(id);
  await endCover(id, { payout: true });
  const wallet = await addWallet(page, buyer);
  await page.goto('/#/positions');
  await openMine(page);
  await expect(card(page, id)).toContainText('This round ended with a payout.');
  await button(page, 'Collect my money').click();
  await expect(card(page, id).locator('.result')).toContainText('You received500');
  await expect(card(page, id)).not.toContainText('Protection you got');
  await expect(card(page, id).locator('.result')).toContainText('You had paid10');
  await expect(card(page, id)).toContainText('you received all the protection you asked for');
  await expect(button(page, 'Collect my money')).toHaveCount(0);
  // The amounts were already open, so the payout needed no second signature.
  expect(await wallet.asked()).toHaveLength(2);

  await wallet.switchTo(investor);
  // Collecting works without opening anything first.
  await button(page, 'Collect my money').click();
  await expect(card(page, id)).toContainText('The money has arrived in your private balance');
  await button(page, 'Open what I received').click();
  await expect(card(page, id).locator('.result')).toContainText('You received4,509.887695');
  await expect(card(page, id)).toContainText('You got back 490.112305 less than you put in.');
});

test('money that was collected has arrived, also when its amount cannot be opened', async ({ page }) => {
  const id = await openRound();
  const [, , , investor] = await fillRound(id);
  await startCover(id);
  await endCover(id, { payout: false });
  await addWallet(page, investor);
  await page.goto('/#/positions');
  await openMine(page);
  await page.evaluate(() => {
    const refused = Promise.reject(new Error('busy'));
    refused.catch(() => undefined);
    Object.assign(window, { opening: refused });
  });
  await button(page, 'Collect my money').click();
  await expect(card(page, id)).toContainText('The money has arrived in your private balance');
  await expect(card(page, id).getByRole('alert')).toContainText('It is still sealed');
  await page.evaluate(() => Object.assign(window, { opening: undefined }));
  await card(page, id).getByRole('alert').getByRole('button', { name: 'Try again' }).click();
  await expect(card(page, id).locator('.result')).toContainText('You received5,009.994506');
  await expect(card(page, id)).toContainText('earned 9.994506 from what buyers paid');
});

test('without a payout a buyer is told that nothing came back, and why', async ({ page }) => {
  const id = await openRound();
  const [buyer] = await fillRound(id);
  await startCover(id);
  await endCover(id, { payout: false });
  await addWallet(page, buyer);
  await page.goto('/#/positions');
  await openMine(page);
  await button(page, 'Collect my money').click();
  await expect(card(page, id).locator('.result')).toContainText('You received0');
  await expect(card(page, id)).toContainText('The 10 you paid kept you protected while the round ran.');
});

test('a cancelled round gives back what was paid, and a wallet that paid nothing is told so', async ({ page }) => {
  const id = await openRound();
  const payer = await newAccount();
  await joinAs(payer, id, 'buy', 500n);
  const short = await newAccount();
  await joinAs(short, id, 'invest', 500n, 100n);
  await startCover(id);
  const wallet = await addWallet(page, payer);
  await page.goto('/#/positions');
  await openMine(page);
  await expect(card(page, id)).toContainText('This round was cancelled.');
  await button(page, 'Take back what I paid').click();
  await expect(card(page, id).locator('.result')).toContainText('You received10');
  await expect(card(page, id)).toContainText('you got back exactly what you paid');

  await wallet.switchTo(short);
  await openMine(page);
  await expect(card(page, id)).toContainText('Nothing was charged and you are not in this round.');
  await expect(card(page, id)).toContainText('There is nothing to collect.');
  await expect(button(page, 'Collect zero')).toHaveClass(/button--quiet/);
  await button(page, 'Collect zero').click();
  await expect(card(page, id)).toContainText('You received0');
  await expect(card(page, id)).toContainText('Nothing was charged and you are not in this round.');
});

test('trying again to read the positions keeps the message and the focus, and then shows all there are by then', async ({
  page,
}) => {
  const me = await newAccount();
  const [first, second] = [await openRound(), await openRound()];
  await joinAs(me, first, 'invest', 100n);
  await addWallet(page, me);
  const reads = await breakReads(page, isPositionsRead);
  await page.goto('/#/positions');
  await expect(main(page).getByRole('alert')).toContainText('Your positions could not be read');
  await joinAs(me, second, 'invest', 100n);
  await expectKeptWhileRetrying(page, 'Your positions could not be read', reads);
  await expect(card(page, first)).toBeVisible();
  await expect(card(page, second)).toBeVisible();
});

test('the button that stands out is to collect money, never zero', async ({ page }) => {
  const me = await newAccount();
  const [older, newer] = [await openRound(), await openRound()];
  await joinAs(me, older, 'invest', 200n, 200n);
  // More than what is left, so nothing was charged. It is the newest, so it comes first.
  await joinAs(me, newer, 'invest', 500n, 100n);
  await startCover(older);
  await startCover(newer);
  await addWallet(page, me);
  await page.goto('/#/positions');
  // As long as it is sealed, it may be money.
  await expect(card(page, newer).getByRole('button', { name: /^(Collect|Take back)/ })).not.toHaveClass(/quiet/);
  await openMine(page);
  await expect(card(page, newer).getByRole('button', { name: 'Collect zero' })).toHaveClass(/quiet/);
  await expect(card(page, older).getByRole('button', { name: 'Take back what I paid' })).not.toHaveClass(/quiet/);
});

test('a buyer can have the filled cover worked out, and then open it', async ({ page }) => {
  const id = await openRound();
  const [buyer] = await fillRound(id);
  await startCover(id);
  await addWallet(page, buyer);
  await page.goto('/#/positions');
  await openMine(page);
  await expect(card(page, id)).toContainText('Protection you gotCan be worked out');
  await page.getByText('Did buyers get all the protection they asked for?').click();
  await button(page, 'Work out my part').click();
  await expect(card(page, id)).toContainText('Protection you got500');
  await expect(page.getByText('Did buyers get all the protection they asked for?')).toHaveCount(0);
});

test('the filled cover has a row wherever it can be worked out, and nowhere else', async ({ page }) => {
  const id = await openRound(8);
  const [buyer] = await fillRound(id);
  const investor = await newAccount();
  await joinAs(investor, id, 'invest', 500n);
  const short = await newAccount();
  await joinAs(short, id, 'buy', 5_000n, 1n);
  await startCover(id);
  const wallet = await addWallet(page, short);
  await page.goto('/#/positions');
  await openMine(page);
  // It paid nothing, so there is no cover to work out.
  await expect(card(page, id)).toContainText('Nothing was charged');
  await expect(card(page, id)).not.toContainText('Protection you got');

  await endCover(id, { payout: true });
  await wallet.switchTo(buyer);
  await page.reload();
  await openMine(page);
  // Over, but not collected yet: the step is still offered, and so the row is there.
  await expect(button(page, 'Collect my money')).toBeVisible();
  await expect(card(page, id)).toContainText('Protection you gotCan be worked out');
  await expect(page.getByText('Did buyers get all the protection they asked for?')).toBeVisible();

  // An investor is offered it too, so that asking says nothing, and is told what comes of it.
  await wallet.switchTo(investor);
  await openMine(page);
  await expect(card(page, id)).toContainText('Protection you gotNone, as you invested');
  await expect(page.getByText('Did buyers get all the protection they asked for?')).toBeVisible();
});

test('a visitor who joined nothing can move a round from its cutoff to its end', async ({ page }) => {
  const id = await openRound();
  await fillRound(id);
  await addWallet(page, await newAccount());
  await passTime((await timeLeft(id)) - 60);
  await page.goto('/#/rounds');
  await expect(card(page, id)).toBeVisible();
  // Nothing is offered that the contract would refuse.
  await expect(card(page, id).getByRole('group', { name: /^Next step/ })).toHaveCount(0);

  await passTime(60);
  await page.reload();
  await expect(card(page, id)).toContainText('Anyone can do this, also without having joined.');
  await button(page, 'Close joining').click();
  await button(page, 'Get the answer').click();
  await expect(card(page, id)).toContainText('Protection is running');

  await setPrice(95_000_000n);
  await page.reload();
  await button(page, 'Check the price').click();
  await expect(card(page, id)).toContainText('Done. The price has been checked.');
  await expect(button(page, 'Check the price')).toHaveCount(0);
  await expect(card(page, id)).toContainText('Running: it started at the last check');

  await passTime(2 * 3_600);
  await page.reload();
  await button(page, 'Work out the amounts').click();
  await expect(card(page, id)).toContainText('Finished without a payout');
  await expect(card(page, id).getByRole('group', { name: /^Next step/ })).toHaveCount(0);
});

test('a round that never finished closing can be cancelled by anyone after 7 days', async ({ page }) => {
  const id = await openRound();
  const [buyer] = await fillRound(id);
  await passTime(2 * 3_600);
  await send('closeJoining', id);
  await passTime(2 * 3_600 + 7 * 86_400);
  await addWallet(page, buyer);
  await page.goto('/#/positions');
  await button(page, 'Cancel the round').click();
  await expect(button(page, 'Take back what I paid')).toBeVisible();
});

test('two people pressing at the same time ends calmly, before sending and after', async ({ page }) => {
  const id = await openRound();
  await fillRound(id);
  const wallet = await addWallet(page, await newAccount());
  await passTime(2 * 3_600);
  await page.clock.install();
  await page.goto('/#/rounds');
  await expect(button(page, 'Close joining')).toBeVisible();

  // Someone else is faster by a moment: seen before the wallet is asked. Until then, the page does not look
  // again by itself: it reads the rounds more than once as it opens, and the button would be the next step's.
  await page.waitForLoadState('networkidle');
  await page.clock.pauseAt(Date.now() + 1_000);
  await send('closeJoining', id);
  await button(page, 'Close joining').click();
  await page.clock.resume();
  await expect(page.getByText('Someone has just done this step, so nothing was sent')).toBeVisible();
  expect(await wallet.asked()).toEqual([]);

  await button(page, 'Get the answer').click();
  await expect(card(page, id)).toContainText('Protection is running');
  await passTime(3 * 3_600);
  await page.reload();
  await expect(button(page, 'Work out the amounts')).toBeVisible();

  // Both transactions are under way, and the other one is mined first.
  await chain.setAutomine(false);
  try {
    await button(page, 'Work out the amounts').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await chain.writeContract({
      ...contract,
      functionName: 'settle',
      args: [BigInt(id)],
      account: DEPLOYER,
      gas: 15_000_000n,
      maxPriorityFeePerGas: 10n ** 10n,
      maxFeePerGas: 10n ** 11n,
    });
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await expect(page.getByText('Someone else’s transaction did this step')).toBeVisible();
  await expect(main(page).getByRole('alert')).toHaveCount(0);
  await expect(card(page, id)).toContainText('Finished without a payout');
});

test('a price check that is no longer due is not put down to someone else', async ({ page }) => {
  const id = await openRound();
  await fillRound(id);
  await startCover(id);
  await setPrice(100_000_000n);
  await send('observe', id);
  // The price falls, so that a check is due, and is back before anyone presses.
  await setPrice(95_000_000n);
  const wallet = await addWallet(page, await newAccount());
  await page.clock.install();
  await page.goto('/#/rounds');
  await expect(button(page, 'Check the price')).toBeVisible();
  // The page does not look again by itself before the button is pressed.
  await page.waitForLoadState('networkidle');
  await page.clock.pauseAt(Date.now() + 1_000);
  await setPrice(100_000_000n);
  await button(page, 'Check the price').click();
  await page.clock.resume();
  await expect(main(page)).toContainText('This step is no longer needed or possible right now, so nothing was sent');
  await expect(main(page)).not.toContainText(/Someone (has|else)/);
  expect(await wallet.asked()).toEqual([]);

  // Cover ends while the transaction is on its way. Nobody else did anything.
  await setPrice(95_000_000n);
  await page.reload();
  await chain.setAutomine(false);
  try {
    await button(page, 'Check the price').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await chain.increaseTime({ seconds: 2 * 3_600 });
    await chain.mine({ blocks: 1 });
  } finally {
    await chain.setAutomine(true);
  }
  const notice = main(page).getByRole('alert');
  await expect(notice).toContainText('The network refused that step');
  await expect(notice).toContainText(
    'Only the network fee was used. This step is no longer needed or possible right now.',
  );
  await expect(main(page)).not.toContainText(/Someone (has|else)/);
});

test('a step that failed by itself is not put down to someone who does it later', async ({ page }) => {
  const id = await openRound(6, { maxAges: [300] });
  await fillRound(id);
  await startCover(id);
  await setPrice(95_000_000n);
  await addWallet(page, await newAccount());
  await page.goto('/#/rounds');
  await chain.setAutomine(false);
  try {
    await button(page, 'Check the price').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    // The price goes out of date while the transaction is on its way.
    await chain.increaseTime({ seconds: 400 });
    await chain.mine({ blocks: 1 });
  } finally {
    await chain.setAutomine(true);
  }
  await expect(main(page).getByRole('alert')).toContainText('The network refused that step');
  await endCover(id, { payout: true });
  await expect(card(page, id)).toContainText('Finished with a payout', { timeout: 20_000 });
  await expect(main(page)).not.toContainText(/Someone (has|else)/);
  await expect(main(page).getByRole('alert')).toContainText('The network refused that step');
});

test('when the public answer does not come, it can be asked for again', async ({ page }) => {
  const id = await openRound();
  await fillRound(id);
  await passTime(2 * 3_600);
  await send('closeJoining', id);
  await addWallet(page, await newAccount());
  await page.goto('/#/rounds');
  await expect(button(page, 'Get the answer')).toBeVisible();
  await page.evaluate(() => {
    const refused = Promise.reject(new Error('busy'));
    refused.catch(() => undefined);
    Object.assign(window, { publicAnswer: refused });
  });
  await button(page, 'Get the answer').click();
  await expect(main(page).getByRole('alert')).toContainText('Zama’s network did not give the answer yet.');
  const release = await hold(page, 'publicAnswer');
  await button(page, 'Get the answer').click();
  await expect(page.getByText('Fetching the yes or no from Zama’s network')).toBeVisible();
  await release();
  await expect(card(page, id)).toContainText('Protection is running');
});

test('without a wallet, positions and public steps offer to connect', async ({ page }) => {
  const id = await openRound();
  const account = await newAccount();
  await joinAs(account, id, 'buy', 500n);
  await addWallet(page, account, { connected: false });
  await page.goto('/#/positions');
  await button(page, 'Connect wallet').click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(card(page, id)).toBeVisible();
});

test('the public view shows the real record of a round without a wallet', async ({ page }) => {
  const id = await openRound(7);
  const [buyer, , , investor] = await fillRound(id);
  const short = await newAccount();
  const receipt = await joinAs(short, id, 'buy', 5_000n, 1n);
  await page.goto(`/#/public/${String(id)}`);
  const letter = page.getByRole('table').first();
  await expect(letter).toContainText(buyer);
  const stored = await chain.readContract({ ...contract, functionName: 'getPosition', args: [BigInt(id), buyer] });
  const text = (await letter.textContent())!.replaceAll(/\s/g, '');
  for (const handle of stored.slice(0, 3)) expect(text).toContain((handle as Hex).slice(2));
  await expect(letter.getByText('Sealed', { exact: true })).toHaveCount(4);
  await expect(button(page, 'Connect wallet')).toBeVisible();
  await expect(button(page, 'Open my side')).toHaveCount(0);

  // Everyone looks the same, also the wallet that paid nothing.
  const rows = page.locator('.everyone__table tbody tr');
  await expect(rows).toHaveCount(7);
  const looks = (await rows.allTextContents()).map((row) =>
    row.replace(/0x.{9}/, '').replace(/\d+ \w+ \d+, [\d:]+ UTC/, ''),
  );
  expect(new Set(looks).size).toBe(1);
  await expect(rows.last().getByRole('link')).toHaveAttribute('href', new RegExp(receipt.transactionHash));
  // On a phone too, all of the table is in sight, and a date takes two lines at most.
  await page.setViewportSize({ width: 390, height: 844 });
  const table = page.getByRole('table').last();
  expect(await table.evaluate((one) => one.getBoundingClientRect().right)).toBeLessThanOrEqual(390);
  const date = rows.last().getByRole('link');
  expect(await date.evaluate((one) => new Set([...one.getClientRects()].map(({ top }) => top)).size)).toBe(2);
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByLabel('Wallet', { exact: true }).selectOption(investor);
  await expect(letter).toContainText(investor);

  // From the lower table, the focus goes up to the record, once that shows the wallet picked.
  await page.evaluate(() => {
    document.addEventListener('focusin', ({ target }) => {
      Object.assign(window, { focused: (target as Element).getAttribute('aria-label') });
    });
  });
  await rows.last().getByRole('button').press('Enter');
  await expect(letter).toContainText(short);
  await expect(page.getByRole('region', { name: /^Both sides of the record of/ })).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { focused: string }).focused)).toContain(short.slice(0, 6));
});

test('the public view opens the owner’s side of the same record, and forgets it with the account', async ({ page }) => {
  const id = await openRound();
  const [buyer, , , investor] = await fillRound(id);
  await startCover(id);
  await endCover(id, { payout: true });
  await send('collect', id, investor);
  const wallet = await addWallet(page, investor);
  await page.goto(`/#/public/${String(id)}`);
  const letter = page.getByRole('table').first();
  await expect(letter).toContainText(investor);
  await expect(letter).not.toContainText('Investor');
  await button(page, 'Open my side').click();
  await expect(letter).toContainText('Investor');
  await expect(letter).toContainText('5,000');
  await expect(letter).toContainText('4,509.887695');
  // The world's side is as it was.
  await expect(letter.locator('.reference')).toHaveCount(4);

  // Someone else's record stays sealed.
  await page.getByLabel('Wallet', { exact: true }).selectOption(buyer);
  await expect(letter.getByText('Sealed', { exact: true })).toHaveCount(4);
  await expect(letter).not.toContainText(/5,000|4,509|Investor/);

  await button(page, 'Show mine').click();
  await wallet.switchTo(buyer);
  await expect(letter).toContainText(buyer);
  await expect(letter).not.toContainText(/5,000|4,509|Investor/);
});

test('the public view tells what the contract makes public about both sides', async ({ page }) => {
  const id = await openRound();
  await fillRound(id);
  await page.goto(`/#/public/${String(id)}`);
  const limits = page.getByRole('region', { name: 'What the outside can still learn' });
  await expect(limits).toContainText('whether at least 3 buyers and 3 investors paid');
  await expect(limits).toContainText('exactly three of each, and that everyone paid');
  await expect(limits).toContainText('A cancelled round gives everyone back exactly what they paid');
  await expect(limits).toContainText(
    'can often tell that someone who came alone bought protection, and roughly how much',
  );
  await expect(limits).toContainText('Whether a round paid out, did not, or was cancelled is public');
});

test('a finished round shows what the owner of one of our wallets sees, clearly labelled', async ({ page }) => {
  // The example in tests/local/network.ts is about this round.
  for (let i = 0; i < 3; i++) await openRound();
  const id = await openRound();
  const [ours, other] = await fillRound(id);
  await startCover(id);
  await endCover(id, { payout: true });
  await send('collect', id, ours);
  await page.goto('/#/public');
  const letter = page.getByRole('table').first();
  await expect(letter).toContainText(ours);
  await expect(letter).toContainText('We own this wallet: here is what its owner sees');
  await expect(letter).toContainText('We opened these for you and wrote them down.');
  for (const text of ['Buyer', '500 test USDC', '10 test USDC']) await expect(letter).toContainText(text);
  await expect(letter.locator('.reference')).toHaveCount(4);
  await expect(letter.getByText('Sealed', { exact: true })).toHaveCount(0);
  await page.getByLabel('Wallet', { exact: true }).selectOption(other);
  await expect(letter).not.toContainText('We own this wallet');
  await expect(letter.getByText('Sealed', { exact: true })).not.toHaveCount(0);
  // Nor in any other round.
  await page.goto('/#/public/0');
  await expect(main(page)).not.toContainText('We own this wallet');
});

test('a search that did not find everyone says so, does not repeat by itself, and can go on', async ({ page }) => {
  const id = await openRound();
  await fillRound(id);
  let searches = 0;
  let isHiding = true;
  await page.route(RPC_URLS[0], async (route) => {
    if (!route.request().postData()?.includes('eth_getLogs')) return route.continue();
    searches++;
    if (!isHiding) return route.continue();
    const { id: call } = route.request().postDataJSON() as { id: number };
    return route.fulfill({ json: { jsonrpc: '2.0', id: call, result: [] } });
  });
  await page.goto(`/#/public/${String(id)}`);
  const notice = main(page).getByRole('alert');
  await expect(notice).toContainText('The contract counts 6 wallets. The public log had 0 of them');
  await expect(page.locator('.everyone__table tbody tr')).toHaveCount(3);
  const before = searches;
  await page.waitForTimeout(17_000);
  expect(searches).toBe(before);
  isHiding = false;
  await notice.getByRole('button', { name: 'Search further' }).click();
  await expect(page.locator('.everyone__table tbody tr')).toHaveCount(6);
  await expect(notice).toHaveCount(0);
});

test('the public view explains a round that nobody joined, and a list that cannot be loaded', async ({ page }) => {
  const full = await openRound();
  await fillRound(full);
  const empty = await openRound();
  await page.goto(`/#/public/${String(empty)}`);
  await expect(page.getByRole('heading', { name: `Nobody has joined round ${String(empty)}` })).toBeVisible();

  let refusing = true;
  await page.route(RPC_URLS[0], (route) =>
    refusing && route.request().postData()?.includes('eth_getLogs') ? route.abort() : route.continue(),
  );
  await page.getByRole('link', { name: `See round ${String(full)}` }).click();
  const notice = main(page).getByRole('alert');
  await expect(notice).toContainText('The list of wallets could not be loaded', { timeout: 15_000 });
  // The contract itself still tells about our own test wallets, so the page is not empty.
  const rows = page.locator('.everyone__table tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(page.locator('.reference').first()).toBeVisible();
  await expect(rows.first()).toContainText('Not known');
  refusing = false;
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.everyone__table tbody tr')).toHaveCount(6);
});

for (const width of [1280, 390, 320]) {
  test(`both pages fit ${String(width)} px and work with the keyboard`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const id = await openRound();
    const [buyer] = await fillRound(id);
    await addWallet(page, buyer);
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    await page.goto('/#/positions');
    await button(page, 'Open my amounts').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Your amounts are open' })).toBeFocused();
    expect(await fits()).toBe(true);
    await page.getByRole('link', { name: 'See what the world sees' }).focus();
    await page.keyboard.press('Enter');
    await expect(button(page, 'Open my side')).toBeInViewport();
    await button(page, 'Open my side').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('table').first()).toContainText('Buyer');
    // The button is gone. The focus stays beside it, so the next Tab does not start from the top.
    await expect(page.getByText('You see', { exact: true })).toBeFocused();
    expect(await fits()).toBe(true);
  });
}
