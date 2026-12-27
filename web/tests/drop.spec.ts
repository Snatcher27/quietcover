// A payout on demand: the demo price that anyone can lower, on a chain that runs on this computer.
import { expect, test, type Page } from '@playwright/test';
import type { Hex } from 'viem';

import { publicDemoFeedAbi } from '../src/lib/abi.ts';
import { DROP_SECONDS, DROPPED_PRICE, NORMAL_PRICE, REST_SECONDS } from '../src/lib/drop.ts';
import {
  chain,
  drop,
  fillRound,
  newAccount,
  openRound,
  openVisitorRound,
  passTime,
  prepare,
  send,
  startCover,
  timeLeft,
} from './local/chain.ts';
import { DEPLOYER, DEPLOYMENT } from './local/network.ts';
import { addWallet } from './local/wallet.ts';

const card = (page: Page, id: number) => page.getByRole('article', { name: new RegExp(`Round ${String(id)}\\b`) });
const main = (page: Page) => page.getByRole('main');
const button = (page: Page, name: string | RegExp) => main(page).getByRole('button', { name });
const guide = (page: Page) => page.getByRole('region', { name: 'Here on your own? Try everything' });
const feed = { address: DEPLOYMENT.publicDemoFeed, abi: publicDemoFeedAbi } as const;

let fresh: Hex;
test.beforeEach(async () => {
  fresh = await chain.snapshot();
});
test.afterEach(async () => {
  await chain.revert({ id: fresh });
});

/** A visitor round whose cover runs, joined by six others. */
async function running(terms = {}) {
  const id = await openVisitorRound(terms);
  await fillRound(id);
  await startCover(id);
  return id;
}

test('the site knows the feed’s own numbers', async () => {
  const read = (functionName: 'DROP_SECONDS' | 'REST_SECONDS' | 'DROPPED_PRICE' | 'PRICE') =>
    chain.readContract({ ...feed, functionName });
  expect(await read('DROP_SECONDS')).toBe(BigInt(DROP_SECONDS));
  expect(await read('REST_SECONDS')).toBe(BigInt(REST_SECONDS));
  expect(await read('DROPPED_PRICE')).toBe(DROPPED_PRICE);
  expect(await read('PRICE')).toBe(NORMAL_PRICE);
});

test('a visitor who comes alone joins as the seventh, opens the payout, and collects', async ({ page }) => {
  test.setTimeout(90_000);
  const id = await openVisitorRound();
  await fillRound(id);
  const account = await newAccount();
  await prepare(account, 1_000n);
  await addWallet(page, account);
  await page.goto('/');

  // The rounds page says which round to take, and what it takes.
  await expect(guide(page)).toContainText(`Round ${String(id)} is the one to take. 6 wallets are already in it`);
  await expect(guide(page)).toContainText('Joining closes in 1 hour 59 minutes');
  await expect(guide(page)).toContainText('In a small round, another investor may guess that you bought cover');
  await expect(guide(page)).toContainText(/joining is closed before .* UTC, cover starts\./);
  await expect(guide(page)).toContainText('If not, everyone gets back what they paid. Nobody can tell before.');
  await expect(guide(page)).toContainText('Open the payout, 2 minutes or a little more.');
  await expect(button(page, 'Drop the demo price')).toHaveCount(0);
  await guide(page)
    .getByRole('link', { name: `Start with round ${String(id)}` })
    .click();
  await page.getByRole('radio', { name: 'Buy cover' }).check();
  await page.getByLabel(/^How much cover/).fill('100');
  await button(page, /^Seal and join/).click();
  await expect(page.getByRole('heading', { name: 'Your join is in. Did the payment go through?' })).toBeVisible();

  await passTime(await timeLeft(id));
  await page.goto('/#/positions');
  await page.reload();
  await button(page, 'Close joining').click();
  await button(page, 'Get the answer').click();

  await expect(card(page, id)).toContainText('This lowers the demo price to $0.90 for 10 minutes.');
  await expect(card(page, id)).toContainText('it falls for all of them');
  await expect(card(page, id)).toContainText('at least 3 checks, no more than 1 minute 40 seconds apart');
  await expect(card(page, id)).toContainText(/The network fee is at most 0\.\d+ tBNB/);
  // At $1.00 a check would prove nothing, so none is offered.
  await expect(button(page, 'Check the price')).toHaveCount(0);
  await button(page, 'Drop the demo price').click();

  await expect(card(page, id)).toContainText(/The demo price is \$0\.90 for another (10 minutes|9 minutes)/);
  await expect(page.getByText(/^The demo price is \$0\.90/)).toBeFocused();
  await expect(card(page, id)).toContainText('Shown low for 0 seconds of the 2 minutes needed.');
  await button(page, 'Check the price').click();
  await expect(card(page, id)).toContainText(/Next check in \d+ seconds\./);
  await expect(page.getByText('Stay on this page. The button appears below.')).toBeFocused();
  await expect(button(page, 'Check the price')).toHaveCount(0);

  await passTime(60);
  await page.reload();
  await expect(card(page, id)).toContainText(/Check the price now\. Your transaction must arrive within \d+ seconds\./);
  await expect(card(page, id)).toContainText('After that, the timer starts again from zero.');
  await button(page, 'Check the price').click();
  await expect(card(page, id)).toContainText(/Shown low for 1 minute( \d+ seconds?)? of the 2 minutes needed\./);
  await passTime(65);
  await page.reload();
  await button(page, 'Check the price').click();

  await expect(card(page, id)).toContainText('Payout triggered');
  await expect(card(page, id)).not.toContainText('The demo price is $0.90');
  await button(page, 'Work out the amounts').click();
  await button(page, 'Collect my money').click();
  await button(page, 'Open what I received').click();
  await expect(card(page, id).locator('.result')).toContainText('You received100');
});

test('a drop by someone else is shown to all, with the time left, and none is offered on top', async ({ page }) => {
  const id = await running();
  await drop();
  await page.goto('/');
  // Without a wallet the way to the payout is just as clear.
  await expect(card(page, id)).toContainText('The demo price is $0.90 for another 9 minutes');
  await expect(card(page, id)).toContainText('Check the price now. The first check starts the timer.');
  await expect(card(page, id).getByRole('group', { name: 'Next step: check the price' })).toBeVisible();
  await expect(button(page, 'Drop the demo price')).toHaveCount(0);
  await expect(guide(page)).toContainText(`Cover is already running in round ${String(id)}.`);
  await expect(guide(page)).toContainText('Its demo price is low right now, so you can help to open its payout.');
  await guide(page)
    .getByRole('button', { name: `Go to round ${String(id)}` })
    .click();
  await expect(card(page, id).getByRole('heading')).toBeFocused();

  // Too little of it is left, then it rests, then it can be dropped again.
  await passTime(500);
  await page.reload();
  await expect(card(page, id)).toContainText('Too little time is left to show it low for 2 minutes.');
  await expect(card(page, id)).toContainText('It can be dropped again in 3 minutes');
  await passTime(110);
  await page.reload();
  await expect(card(page, id)).toContainText('The demo price can be dropped again in 1 minute');
  await expect(card(page, id).getByRole('group', { name: /^Next step/ })).toHaveCount(0);
  await passTime(120);
  await page.reload();
  await expect(card(page, id)).toContainText('This lowers the demo price');
  await expect(guide(page)).toContainText('you can drop its demo price and open its payout now.');
});

test('the check that opens the payout is there until the drop ends', async ({ page }) => {
  const id = await running();
  await drop();
  await passTime(DROP_SECONDS - 153);
  await send('observe', id);
  await passTime(70);
  await send('observe', id);
  await passTime(60);
  await addWallet(page, await newAccount());
  await page.goto('/');
  // About 20 seconds are left, and the price has been low for longer than it takes.
  await expect(card(page, id)).toContainText(/Your transaction must arrive within \d+ seconds\./);
  await expect(card(page, id)).toContainText('After that, this drop can no longer open the payout.');
  await button(page, 'Check the price').click();
  await expect(card(page, id)).toContainText('Payout triggered');
});

test('a missed deadline is not said to restart the timer if the drop has no time for that', async ({ page }) => {
  const id = await running();
  await drop();
  await passTime(DROP_SECONDS - 270);
  await send('observe', id);
  await passTime(60);
  await page.goto('/');
  await expect(card(page, id)).toContainText('After that, this drop can no longer open the payout.');
});

test('someone who was a moment too late keeps their place, for a check and for another drop', async ({ page }) => {
  const id = await running();
  await addWallet(page, await newAccount());
  await page.clock.install();
  await page.goto('/');
  // The page does not look again by itself before a button is pressed.
  const freeze = async () => {
    await page.waitForLoadState('networkidle');
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  };
  await button(page, 'Drop the demo price').click();
  await expect(button(page, 'Check the price')).toBeVisible();
  await expect(page.getByText(/^The demo price is \$0\.90/)).toBeFocused();

  await freeze();
  await send('observe', id);
  await button(page, 'Check the price').click();
  await page.clock.resume();
  await expect(page.getByText('Someone has just done this step, so nothing was sent')).toBeFocused();

  // The drop of their own is long over when someone else starts the next one.
  await passTime(DROP_SECONDS + REST_SECONDS);
  await expect(button(page, 'Drop the demo price')).toBeVisible({ timeout: 20_000 });
  await freeze();
  await drop();
  await button(page, 'Drop the demo price').click();
  await page.clock.resume();
  await expect(main(page)).toContainText('Someone has just lowered the price, so nothing was sent');
  await expect(page.getByText(/^The demo price is \$0\.90/)).toBeFocused();
});

test('with two rounds under way, the focus stays with the one that was acted on', async ({ page }) => {
  const ids = [await openVisitorRound(), await openVisitorRound()];
  for (const id of ids) await fillRound(id);
  for (const id of ids.reverse()) await startCover(id);
  await addWallet(page, await newAccount());
  await page.goto('/');
  await expect(button(page, 'Drop the demo price')).toHaveCount(2);
  const [upper, lower] = [page.getByRole('article').nth(0), page.getByRole('article').nth(1)];
  await lower.getByRole('button', { name: 'Drop the demo price' }).click();
  await expect(upper).toContainText('The demo price is $0.90');
  await expect(lower.getByText(/^The demo price is \$0\.90/)).toBeFocused();
  await lower.getByRole('button', { name: 'Check the price' }).click();
  await expect(lower.getByText('Stay on this page. The button appears below.')).toBeFocused();
});

for (const connected of [true, false]) {
  const who = connected ? 'a reader with a wallet' : 'a reader without a wallet';
  test(`what a stranger does with the price leaves ${who} where they are`, async ({ page }) => {
    const id = await running();
    if (connected) await addWallet(page, await newAccount());
    await page.goto('/');
    await expect(card(page, id)).toContainText('This lowers the demo price');
    const place = () => page.evaluate(() => [scrollY, document.activeElement === document.body]);
    await drop();
    await expect(card(page, id)).toContainText('The demo price is $0.90', { timeout: 20_000 });
    expect(await place()).toEqual([0, true]);
    await send('observe', id);
    await expect(card(page, id)).toContainText('Next check in', { timeout: 20_000 });
    expect(await place()).toEqual([0, true]);
  });
}

test('a price check is not sent once the drop is over', async ({ page }) => {
  const id = await running();
  await drop();
  await passTime(DROP_SECONDS - 130);
  await send('observe', id);
  await passTime(60);
  const wallet = await addWallet(page, await newAccount());
  await page.clock.install();
  await page.goto('/');
  await expect(button(page, 'Check the price')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.clock.pauseAt(Date.now() + 1_000);
  await passTime(80);
  await button(page, 'Check the price').click();
  await page.clock.resume();
  await expect(main(page)).toContainText('so nothing was sent and you paid nothing.');
  expect(await wallet.asked()).toEqual([]);
});

test('two people dropping at once ends calmly, before sending and after', async ({ page }) => {
  const id = await running();
  const wallet = await addWallet(page, await newAccount());
  await page.clock.install();
  await page.goto('/');
  await expect(button(page, 'Drop the demo price')).toBeVisible();
  // The page does not look again by itself before the button is pressed.
  await page.waitForLoadState('networkidle');
  await page.clock.pauseAt(Date.now() + 1_000);
  await drop();
  await button(page, 'Drop the demo price').click();
  await page.clock.resume();
  await expect(main(page)).toContainText(
    'Someone has just lowered the price, so nothing was sent and you paid nothing.',
  );
  await expect(card(page, id)).toContainText('The demo price is $0.90 for another');
  expect(await wallet.asked()).toEqual([]);

  // Both transactions are under way, and the other one is mined first.
  await passTime(DROP_SECONDS + REST_SECONDS);
  await page.reload();
  await expect(button(page, 'Drop the demo price')).toBeVisible();
  await chain.setAutomine(false);
  try {
    await button(page, 'Drop the demo price').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await chain.writeContract({
      ...feed,
      functionName: 'drop',
      account: DEPLOYER,
      gas: 80_000n,
      maxPriorityFeePerGas: 10n ** 10n,
      maxFeePerGas: 10n ** 11n,
    });
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await expect(main(page)).toContainText('Someone else’s transaction did this step, so this one was not needed.');
  await expect(main(page).getByRole('alert')).toHaveCount(0);
  await expect(card(page, id)).toContainText('The demo price is $0.90 for another');
});

test('a round that ends too soon says so instead of offering a drop', async ({ page }) => {
  const id = await running();
  await passTime(2 * 3_600 - 200);
  await page.goto('/');
  await expect(card(page, id)).toContainText('Too late to see a payout in this round');
  await expect(card(page, id)).toContainText('When cover ends, the round will most likely finish without one.');
  await expect(button(page, 'Drop the demo price')).toHaveCount(0);
  await expect(guide(page)).toHaveCount(0);
});

test('a round on the owner’s demo price has no such button, and is not the one to take', async ({ page }) => {
  const id = await openRound(7);
  await fillRound(id);
  await page.goto('/');
  await expect(card(page, id)).toBeVisible();
  await expect(guide(page)).toHaveCount(0);
  await startCover(id);
  await page.reload();
  await expect(card(page, id)).toContainText('Cover is running');
  await expect(main(page)).not.toContainText(/drop the demo price/i);
});

test('at 390 px the drop fits', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await running();
  await openVisitorRound().then(fillRound);
  await drop();
  await page.goto('/');
  await expect(card(page, id)).toContainText('The demo price is $0.90');
  await expect(guide(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
