// The demo without a wallet, in three presses, on a chain that runs on this computer. SHOTS=folder keeps a picture of
// every screen, at the width of the test.
import { expect, test, type Page } from '@playwright/test';
import type { Address } from 'viem';

import { DROP_SECONDS, REST_SECONDS } from '../src/lib/feed.ts';
import {
  chain,
  drop,
  fillRound,
  finishClosing,
  hasJoined,
  joinAs,
  newAccount,
  openVisitorRound,
  passTime,
  send,
} from './local/chain.ts';
import { payGuests } from './local/guest.ts';
import { RPC_URLS } from './local/network.ts';
import { countDraws, scene } from './local/scene.ts';
import { addWallet } from './local/wallet.ts';
import { expectWholeThings } from './local/whole.ts';

const main = (page: Page) => page.getByRole('main');
const button = (page: Page, name: string | RegExp) => main(page).getByRole('button', { name, exact: true });
const title = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name });
const sent = (address: Address) => chain.getTransactionCount({ address });
/** The page looks again every 15 seconds. */
const SOON = { timeout: 25_000 };
const RESULT = 'You paid 20. You received 1,000.';

async function shot(page: Page, name: string) {
  const { width } = page.viewportSize()!;
  if (width < 800) await expectWholeThings(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Every button and every link that stands alone is large enough for a finger.
  const small = await main(page).evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>('button, .button, summary, .sizes label')]
      .filter((one) => one.checkVisibility() && one.offsetHeight < 44)
      .map((one) => one.textContent),
  );
  expect(small).toEqual([]);
  const { SHOTS } = process.env;
  if (!SHOTS) return;
  await page.evaluate(() => {
    scrollTo(0, 0);
  });
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${SHOTS}/${name}-${String(width)}.png` });
  // The whole way is gone on a wide screen too, by a test of its own. What can go wrong is only looked at there.
  if (width !== 390 || name < '10') return;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${SHOTS}/${name}-1280.png` });
  await page.setViewportSize({ width: 390, height: 844 });
}

test.use({ viewport: { width: 390, height: 844 } });
let fresh: `0x${string}`;
test.beforeEach(async () => {
  fresh = await chain.snapshot();
});
test.afterEach(async () => {
  await chain.setAutomine(true);
  await chain.revert({ id: fresh });
});

/** A demo round with its last place free. */
async function demoRound(terms = {}) {
  const id = await openVisitorRound({ lowFor: 90, maxGap: 89, ...terms });
  await fillRound(id);
  return id;
}

/** The address of the guest wallet, as the page shows it. */
async function guestOf(page: Page): Promise<Address> {
  await page.getByRole('button', { name: /^Your guest wallet/ }).click();
  const dialog = page.getByRole('dialog');
  const address = (await dialog.locator('.address').textContent()) as Address;
  await dialog.getByRole('button', { name: 'Close' }).click();
  return address;
}

/** Holds back Zama's part: `sealing`, `publicAnswer` or `opening`, until it is let go. */
const hold = (page: Page, what: string) =>
  page.evaluate((name) => {
    Object.assign(window, { [name]: new Promise((resolve) => Object.assign(window, { [`free ${name}`]: resolve })) });
  }, what);
const letGo = (page: Page, what: string) =>
  page.evaluate((name) => {
    (window as unknown as Record<string, () => void>)[`free ${name}`]!();
  }, what);

/** The checks are due after about 50 and 97 seconds. The chain's clock is moved, and the page sees it at its next look. */
async function waitOut(page: Page) {
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
  await passTime(51);
  await expect
    .poll(
      async () => Number((await main(page).locator('.guide__bar span').getAttribute('style'))?.match(/[\d.]+/)?.[0]),
      SOON,
    )
    .toBeGreaterThan(0.7);
  await passTime(46);
}

/** Everything that the page sends anywhere. */
function listen(page: Page) {
  const all: string[] = [];
  page.on('request', (request) => all.push(`${request.url()} ${request.postData() ?? ''}`));
  page.on('console', (message) => all.push(message.text()));
  return all;
}

test('without a wallet, from the first page to the payout in three presses', async ({ page }) => {
  test.setTimeout(170_000);
  await demoRound();
  await payGuests(page);
  const draws = await countDraws(page);
  const said = listen(page);
  const coinIs = (place: string) => expect(scene(page)).toHaveAttribute('data-place', place);
  await page.goto('/');
  await page.getByRole('link', { name: 'Try it', exact: true }).click();

  await expect(title(page, 'Try it now, without a wallet')).toBeVisible();
  await expect(main(page)).toContainText('Free demo, about 4 minutes');
  await expect(main(page)).toContainText('You buy 1,000 of protection for 20, in test money.');
  await expect(button(page, 'Use my own wallet')).toHaveClass(/button--quiet/);
  await shot(page, '01-start');
  await main(page).getByText('Change', { exact: true }).click();
  await main(page).getByText('Good to know').click();
  await expect(main(page)).toContainText('Its key stays in this browser, and we do not get it.');
  await expect(main(page)).toContainText('the six other wallets in this round are ours');
  await shot(page, '02-start-details');

  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'Buying your protection')).toBeFocused();
  await expect(main(page)).toContainText('Step 1 of 3');
  await expect(main(page).getByRole('status')).toContainText('Sealing what you buy. About 15 seconds', SOON);
  await expect(page.getByRole('row', { name: /^Protection/ })).toHaveText(/1,000Nothing yet$/);
  // The picture leaves the processor to the encryption.
  await page.waitForTimeout(400);
  const sofar = await draws();
  await page.waitForTimeout(700);
  expect(await draws()).toBe(sofar);
  await coinIs('up');
  await shot(page, '03-buying');
  await letGo(page, 'sealing');

  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  await expect(main(page)).toContainText('Step 2 of 3');
  await expect(page.getByRole('row', { name: /^Protection/ })).toHaveText(/1,000Sealed$/);
  await coinIs('line');
  const account = await guestOf(page);
  expect(await sent(account)).toBe(4);
  await shot(page, '04-bought');
  await hold(page, 'publicAnswer');
  await button(page, 'Let the price fall').click();
  await expect(main(page).getByRole('status')).toContainText('Starting your protection. About 20 seconds');
  await shot(page, '05-starting');
  await letGo(page, 'publicAnswer');
  await expect(title(page, 'The price has fallen')).toBeVisible();
  await expect(main(page)).toContainText(/Payout opens in 1 minute \d+ seconds/);
  await coinIs('net');
  await shot(page, '06-price-low');
  await waitOut(page);

  await expect(title(page, 'Your payout is ready')).toBeVisible(SOON);
  await expect(main(page)).toContainText('Step 3 of 3');
  await coinIs('net');
  await shot(page, '07-payout-ready');
  expect(await sent(account)).toBe(7);
  await hold(page, 'opening');
  await button(page, 'Collect').click();
  await expect(title(page, 'Opening your result')).toBeFocused();
  await expect(main(page)).not.toContainText(/You (paid|received)/);
  await shot(page, '08-opening');
  await letGo(page, 'opening');

  await expect(title(page, RESULT)).toBeVisible();
  await expect(page.getByRole('row', { name: /^Received/ })).toHaveText(/1,000Sealed$/);
  await coinIs('back');
  await shot(page, '09-result');
  expect(await sent(account)).toBe(8);
  await expect(main(page).getByRole('alert')).toHaveCount(0);

  const key = (await page.evaluate(() => localStorage.getItem('quietcover:guest')))!;
  expect(key).toMatch(/^0x[0-9a-f]{64}$/);
  expect(said.length).toBeGreaterThan(20);
  expect(said.filter((one) => one.includes(key.slice(2)))).toEqual([]);
});

test('on a wide screen, with the keyboard alone and without motion', async ({ page }) => {
  test.setTimeout(170_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await demoRound();
  await payGuests(page);
  await page.goto('/#/try');
  const press = async (name: string) => {
    await expect(button(page, name)).toBeVisible(SOON);
    // From the heading, the button is the next thing but for what can be read before it.
    for (let i = 0; i < 12; i++) {
      if (await button(page, name).evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(button(page, name)).toBeFocused();
    await page.keyboard.press('Enter');
  };
  await shot(page, '01-start');
  await main(page).getByText('Change', { exact: true }).click();
  await main(page).getByText('Good to know').click();
  await shot(page, '02-start-details');
  await main(page).getByText('Good to know').click();
  await title(page, /./).focus();
  await hold(page, 'sealing');
  await press('Buy protection');
  await expect(title(page, 'Buying your protection')).toBeFocused();
  await expect(main(page).getByRole('status')).toContainText('Sealing what you buy', SOON);
  await shot(page, '03-buying');
  await letGo(page, 'sealing');
  await expect(title(page, 'Now let the price fall')).toBeFocused(SOON);
  await expect(main(page).getByRole('status')).toContainText('You can press the button now.');
  await shot(page, '04-bought');
  await hold(page, 'publicAnswer');
  await press('Let the price fall');
  await expect(main(page).getByRole('status')).toContainText('Starting your protection');
  await shot(page, '05-starting');
  await letGo(page, 'publicAnswer');
  await expect(title(page, 'The price has fallen')).toBeFocused();
  // Nothing moves by itself.
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await shot(page, '06-price-low');
  await waitOut(page);
  await expect(title(page, 'Your payout is ready')).toBeFocused(SOON);
  await shot(page, '07-payout-ready');
  await hold(page, 'opening');
  await press('Collect');
  await expect(title(page, 'Opening your result')).toBeVisible();
  await shot(page, '08-opening');
  await letGo(page, 'opening');
  await expect(title(page, RESULT)).toBeFocused();
  await shot(page, '09-result');
});

test('a reload at any point goes on where it was, without another press and without sending anything twice', async ({
  page,
}) => {
  test.setTimeout(200_000);
  await demoRound();
  const endpoint = await payGuests(page);
  endpoint.pays = 0n;
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  const status = main(page).getByRole('status');
  await expect(status).toContainText('Paying the network fees for you');
  await page.reload();
  await expect(status).toContainText('Paying the network fees for you');
  const account = endpoint.asked[0]!;
  // Each transaction waits for a block, and the page is loaded again while it does.
  await chain.setAutomine(false);
  await chain.setBalance({ address: account, value: 10n ** 18n });
  const waits = async (count: number) => {
    const noted = () =>
      page.evaluate((key) => localStorage.getItem(key), `quietcover:pending:${account.toLowerCase()}`);
    await expect.poll(noted, SOON).not.toBeNull();
    const before = await noted();
    await page.reload();
    await page.waitForTimeout(1_000);
    expect(await chain.getTransactionCount({ address: account, blockTag: 'pending' })).toBe(count);
    await chain.mine({ blocks: 1 });
    // The next one may be on its way at once.
    await expect.poll(noted, SOON).not.toBe(before);
  };
  for (const count of [1, 2]) await waits(count);
  // Sealing is not kept: it is done again.
  await hold(page, 'sealing').catch(() => undefined);
  for (const count of [3, 4]) await waits(count);
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  await page.reload();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  // What was bought is known, as it was the usual amount.
  await expect(page.getByRole('row', { name: /^Protection/ })).toHaveText(/1,000Sealed$/);
  await button(page, 'Let the price fall').click();
  await waits(5);
  await chain.setAutomine(true);
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
  await passTime(51);
  await page.reload();
  await expect.poll(() => sent(account), SOON).toBe(6);
  await passTime(46);
  await page.reload();
  await expect(title(page, 'Your payout is ready')).toBeVisible(SOON);
  await page.reload();
  await chain.setAutomine(false);
  await button(page, 'Collect').click(SOON);
  await waits(8);
  await chain.setAutomine(true);
  await expect(title(page, RESULT)).toBeVisible(SOON);
  await page.reload();
  await expect(title(page, RESULT)).toBeVisible(SOON);
  expect(await sent(account)).toBe(8);
  expect(new Set(endpoint.asked).size).toBe(1);
});

/** Goes as far as the second press. */
async function buy(page: Page) {
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  return guestOf(page);
}

test('when a node takes a transaction and its answer is lost, it is found again and not sent twice', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await demoRound();
  await payGuests(page);
  const offered = new Set<string>();
  const heard = new Set<string>();
  await page.route(RPC_URLS[0], async (route) => {
    const text = route.request().postData() ?? '';
    if (!text.includes('eth_sendRawTransaction')) return route.continue();
    offered.add(text.split('"params"')[1]!);
    // The first answer to each is lost, after the node has it.
    await route.fetch();
    if (heard.has(text.split('"params"')[1]!)) return route.continue();
    heard.add(text.split('"params"')[1]!);
    return route.abort();
  });
  const account = await buy(page);
  await expect(main(page).getByRole('alert')).toHaveCount(0);
  expect(offered.size).toBe(4);
  expect(await sent(account)).toBe(4);
});

test('a lost connection is waited out, and the press still counts', async ({ page, context }) => {
  test.setTimeout(150_000);
  await demoRound();
  await payGuests(page);
  const account = await buy(page);
  await hold(page, 'publicAnswer');
  await button(page, 'Let the price fall').click();
  await expect(main(page).getByRole('status')).toContainText('Starting your protection');
  await context.setOffline(true);
  await letGo(page, 'publicAnswer');
  await page.waitForTimeout(4_000);
  await context.setOffline(false);
  await expect(title(page, 'The price has fallen')).toBeVisible({ timeout: 40_000 });
  expect(await sent(account)).toBe(5);
  // The wait that is counted down is not late, however long it is.
  await page.waitForTimeout(47_000);
  await expect(main(page)).toContainText('Watching the price for you');
  await expect(main(page)).not.toContainText('longer than usual');
});

test('a closed laptop: the check comes too late, and the time starts again by itself', async ({ page }) => {
  test.setTimeout(150_000);
  await demoRound();
  await payGuests(page);
  const account = await buy(page);
  await button(page, 'Let the price fall').click();
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
  await passTime(150);
  await expect(main(page)).toContainText('so the time started again from zero', SOON);
  await expect(main(page)).toContainText(/Payout opens in 1 minute/);
  await shot(page, '20-time-started-again');
  // Closed for longer than the price is low: it goes back up, and then falls again by itself.
  await passTime(DROP_SECONDS - 150);
  await expect(title(page, 'The price is going back up')).toBeVisible(SOON);
  await shot(page, '21-price-rests');
  await passTime(REST_SECONDS + 5);
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
  await waitOut(page);
  await expect(title(page, 'Your payout is ready')).toBeVisible(SOON);
  expect(await sent(account)).toBe(9);
});

test('when someone else takes the last place, it goes on in the next round, and says so', async ({ page }) => {
  test.setTimeout(120_000);
  const first = await demoRound();
  const second = await demoRound({ cutoffIn: 5.5 * 86_400 });
  await payGuests(page);
  await page.goto(`/#/try/${String(first)}`);
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(main(page).getByRole('status')).toContainText('Sealing what you buy', SOON);
  await joinAs(await newAccount(), first, 'invest', 10n);
  await expect(main(page).getByRole('alert')).toContainText(`so you go on with round ${String(second)}`, SOON);
  await shot(page, '22-place-taken');
  await letGo(page, 'sealing');
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  const account = await guestOf(page);
  expect(await hasJoined(first, account)).toBe(false);
  expect(await hasJoined(second, account)).toBe(true);
});

test('when someone else takes the steps, it goes on from wherever the round is', async ({ page }) => {
  test.setTimeout(120_000);
  const id = await demoRound();
  await payGuests(page);
  const account = await buy(page);
  await finishClosing(id);
  await drop();
  await send('observe', id);
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
  await expect(main(page)).toContainText('Someone else let the price fall for your round');
  await waitOut(page);
  await expect(title(page, 'Your payout is ready')).toBeVisible(SOON);
  expect(await sent(account)).toBe(6);
});

test('while the price is low nobody can buy: it says so, offers the tour, and opens by itself', async ({ page }) => {
  test.setTimeout(120_000);
  await demoRound();
  await payGuests(page);
  await drop();
  await page.goto('/#/try');
  await expect(title(page, 'Someone else is trying it right now')).toBeVisible();
  await expect(main(page)).toContainText(/It opens again in \d+ minutes/);
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toHaveAttribute('href', '#/tour');
  await shot(page, '10-paused');
  await passTime(DROP_SECONDS + 5);
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click(SOON);
  await expect(main(page).getByRole('status')).toContainText('Sealing what you buy', SOON);
  await passTime(REST_SECONDS);
  // It falls while this guest is sealing.
  await drop();
  await letGo(page, 'sealing');
  await expect(main(page)).toContainText(/You can buy again in \d+ minutes/, SOON);
  await expect(main(page).getByRole('link', { name: 'See a real run meanwhile' })).toBeVisible();
  await expect(title(page, 'Someone else is trying it right now')).toBeVisible();
  await shot(page, '23-paused-after-the-press');
  await passTime(DROP_SECONDS + 5);
  // It is bought now, and the price rests from what the other one did.
  await expect(main(page)).toContainText('Someone else has just let it fall.', SOON);
  await passTime(REST_SECONDS);
  await expect(button(page, 'Let the price fall')).toBeVisible(SOON);
});

test('without an open round it says so, and goes on when one opens', async ({ page }) => {
  const id = await openVisitorRound({ lowFor: 90, maxGap: 89 });
  await payGuests(page);
  await page.goto('/#/try');
  await expect(title(page, 'No demo round is open right now')).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toBeVisible();
  await expect(button(page, 'Use my own wallet')).toBeVisible();
  await shot(page, '11-no-round');
  await fillRound(id);
  await expect(button(page, 'Buy protection')).toBeVisible(SOON);
});

for (const [code, name] of [
  ['limit-visitor', 'You have had today’s free runs'],
  ['limit-today', 'Today’s free runs are used up'],
  ['no-money', 'Guest mode is taking a break'],
  ['not-ready', 'Guest mode is not open yet'],
  ['chain-silent', 'The test network is not answering'],
  ['silent', 'Our server is not answering'],
] as const) {
  test(`${code}: said before and after the press, with two ways on`, async ({ page }) => {
    await demoRound();
    const endpoint = await payGuests(page);
    endpoint.status = code;
    await page.goto('/#/try');
    const twoWays = async () => {
      await expect(title(page, name)).toBeVisible({ timeout: 30_000 });
      await expect(main(page).getByRole('link', { name: 'See a real run' })).toHaveAttribute('href', '#/tour');
      await expect(button(page, 'Use my own wallet')).toBeVisible();
      await expect(button(page, 'Buy protection')).toHaveCount(0);
    };
    await twoWays();
    await shot(page, `12-${code}`);
    endpoint.status = 'ready';
    Object.assign(endpoint, { code, pays: 0n });
    await page.reload();
    await button(page, 'Buy protection').click();
    await twoWays();
    const [account] = endpoint.asked;
    // Every question is for the same address.
    expect(new Set(endpoint.asked).size).toBe(1);
    if (code !== 'silent' && code !== 'chain-silent') return;
    // The payment arrives after all: only the balance counts.
    await chain.setBalance({ address: account!, value: 10n ** 18n });
    await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  });
}

test('if the network’s fees are higher than what a guest gets, it does not begin', async ({ page }) => {
  await demoRound();
  const endpoint = await payGuests(page);
  endpoint.pays = 10n ** 12n;
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'The test network is too busy right now')).toBeVisible(SOON);
  await shot(page, '13-fees-too-high');
  expect(await sent(endpoint.asked[0]!)).toBe(0);
});

test('a wallet that gets no second payment is replaced by a new one, if nothing is lost with it', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  const endpoint = await payGuests(page);
  Object.assign(endpoint, { code: 'used', pays: 0n });
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect.poll(() => new Set(endpoint.asked).size).toBeGreaterThan(1);
  Object.assign(endpoint, { code: 'sent', pays: 10n ** 18n });
  // Not for ever: after two new ones, it takes a press.
  const buttonOrDone = button(page, 'Start again with a new one').or(title(page, 'Now let the price fall'));
  await expect(buttonOrDone).toBeVisible(SOON);
  expect(new Set(endpoint.asked).size).toBeLessThanOrEqual(3);
});

test('a guest wallet that runs out in the middle says so, and a new one can begin again', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  await demoRound({ cutoffIn: 5.5 * 86_400 });
  const endpoint = await payGuests(page);
  const account = await buy(page);
  await chain.setBalance({ address: account, value: 0n });
  Object.assign(endpoint, { code: 'used', pays: 0n });
  await page.reload();
  await button(page, 'Let the price fall').click();
  await expect(title(page, 'This guest wallet is used up')).toBeVisible(SOON);
  await expect(main(page)).toContainText('What it bought stays behind in this round.');
  await shot(page, '24-used-up');
  Object.assign(endpoint, { code: 'sent', pays: 10n ** 18n });
  await button(page, 'Start again with a new one').click();
  await expect(title(page, 'Try it now, without a wallet')).toBeFocused(SOON);
  await button(page, 'Buy protection').click();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  expect(await guestOf(page)).not.toBe(account);
});

test('what fails again and again stops with one button, which goes on', async ({ page }) => {
  test.setTimeout(120_000);
  await demoRound();
  await payGuests(page);
  await page.goto('/#/try');
  await page.evaluate(() => {
    const broken = Promise.reject(new Error('Zama is away'));
    broken.catch(() => undefined);
    Object.assign(window, { sealing: broken });
  });
  await button(page, 'Buy protection').click();
  await expect(main(page).getByRole('status')).toContainText('That did not work yet. Trying again', SOON);
  await expect(title(page, 'That did not go through')).toBeVisible({ timeout: 40_000 });
  await expect(button(page, 'Try again')).toBeVisible();
  await expect(main(page).getByRole('alert')).toContainText('What is done already stays done.');
  await shot(page, '25-stopped');
  expect(await sent(await guestOf(page))).toBe(2);
  await page.evaluate(() => {
    Object.assign(window, { sealing: undefined });
  });
  await button(page, 'Try again').click();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
});

test('another amount is bought as chosen, is never written down, and is asked for again after a reload', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await demoRound();
  const endpoint = await payGuests(page);
  endpoint.pays = 0n;
  const choose = async () => {
    await main(page).getByText('Change', { exact: true }).click();
    await page.getByRole('radio', { name: '5,000' }).check();
    await expect(main(page)).toContainText('You buy 5,000 of protection for 100');
    await button(page, 'Buy protection').click();
  };
  await page.goto('/#/try');
  await choose();
  await expect(page.getByRole('row', { name: /^Protection/ })).toContainText('5,000', SOON);
  expect(await page.evaluate(() => JSON.stringify(Object.entries(localStorage)))).not.toMatch(/5,?000\b/);
  await page.reload();
  await expect(main(page).getByRole('alert')).toContainText('it does not remember amounts', SOON);
  await shot(page, '26-choose-again');
  endpoint.pays = 10n ** 18n;
  await choose();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  await page.reload();
  await expect(page.getByRole('row', { name: /^Protection/ })).toHaveText(/Only you can open itSealed$/, SOON);
});

test('where nothing can be stored, it works until the page closes, and says so', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  await payGuests(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
  });
  await buy(page);
  await expect(main(page)).toContainText('Your guest wallet is gone when you close or reload the page.');
  await shot(page, '27-nothing-stored');
  await page.reload();
  await expect(title(page, 'No demo round is open right now')).toBeVisible(SOON);
});

test('a guest can leave and come back, and a wallet of one’s own takes over for good', async ({ page }) => {
  test.setTimeout(120_000);
  await demoRound();
  await payGuests(page);
  await addWallet(page, (await chain.getAddresses())[15]!, { connected: false });
  const account = await buy(page);
  await page.getByRole('button', { name: /^Your guest wallet/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Do not send anything to it.');
  const inView = () => expect(page.getByRole('heading', { name: 'Your guest wallet' })).toBeInViewport({ ratio: 1 });
  await inView();
  for (const width of [1280, 390]) {
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('button', { name: /^Your guest wallet/ }).click();
    await inView();
    await page.waitForTimeout(400);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/28-guest-wallet-${String(width)}.png` });
  }
  await page.getByRole('button', { name: 'Leave the guest wallet' }).click();
  await expect(title(page, 'No demo round is open right now')).toBeVisible();
  await main(page).getByText('Have you begun the demo already?').click();
  await button(page, 'Go on as a guest').click();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  expect(await guestOf(page)).toBe(account);

  // Other pages know the guest wallet as a wallet like any other.
  await page.goto('/#/positions');
  await expect(page.getByRole('link', { name: 'Continue the demo' })).toBeVisible(SOON);

  await page.getByRole('button', { name: /^Your guest wallet/ }).click();
  await page.getByRole('button', { name: 'Leave the guest wallet' }).click();
  await demoRound({ cutoffIn: 5.5 * 86_400 });
  await page.goto('/#/try');
  await button(page, 'Use my own wallet').click(SOON);
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(main(page)).toContainText('Step 1 of 8', SOON);
  await page.getByRole('button', { name: /^Your wallet/ }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(title(page, 'Try it now, without a wallet')).toBeVisible(SOON);
});

test('doing it again makes a new guest wallet', async ({ page }) => {
  test.setTimeout(170_000);
  await demoRound();
  await demoRound({ cutoffIn: 5.5 * 86_400 });
  await payGuests(page);
  const account = await buy(page);
  await button(page, 'Let the price fall').click();
  await waitOut(page);
  await button(page, 'Collect').click(SOON);
  await expect(title(page, RESULT)).toBeVisible(SOON);
  await passTime(DROP_SECONDS);
  await button(page, 'Do it again').click(SOON);
  await expect(title(page, 'Try it now, without a wallet')).toBeVisible(SOON);
  expect(await guestOf(page)).not.toBe(account);
});
