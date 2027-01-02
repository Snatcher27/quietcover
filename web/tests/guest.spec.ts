// The demo without a wallet, in three presses, on a chain that runs on this computer. SHOTS=folder keeps a picture of
// every screen, at the width of the test.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { toFunctionSelector, type Address } from 'viem';

import { publicDemoFeedAbi, quietCoverAbi } from '../src/lib/abi.ts';
import { DROP_SECONDS, REST_SECONDS } from '../src/lib/feed.ts';
import {
  chain,
  drop,
  droppedUntil,
  fillRound,
  finishClosing,
  hasJoined,
  joinAs,
  newAccount,
  openVisitorRound,
  OTHER_FEED,
  passTime,
  send,
} from './local/chain.ts';
import { payGuests } from './local/guest.ts';
import { DEPLOYER, DEPLOYMENT, RPC_URLS } from './local/network.ts';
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
  await chain.setIntervalMining({ interval: 0 });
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
  await main(page).getByRole('link', { name: 'Try it' }).first().click();

  await expect(title(page, 'Try it now, without a wallet')).toBeVisible();
  await expect(main(page)).toContainText('Free demo, about 3 minutes');
  await expect(main(page)).toContainText('You buy 1,000 of protection for 20, in test money.');
  await expect(main(page)).toContainText('If the price stays low, it pays you 1,000.');
  await expect(button(page, 'Use my own wallet')).toHaveClass(/button--quiet/);
  await shot(page, '01-start');
  await main(page).getByText('Change', { exact: true }).click();
  await main(page).getByText('Good to know').click();
  await expect(main(page)).toContainText('Its key stays in this browser, and we do not get it.');
  await expect(main(page)).toContainText('We pay its network fees from the one address that pays for every guest');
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
  await expect(main(page)).toContainText('Zama’s encryption sealed your amounts, and only you can open them.');
  await expect(main(page).getByRole('link', { name: 'What is private' })).toHaveAttribute('href', '#/privacy');
  await shot(page, '09-result');
  await main(page).getByText('More about this result').click();
  await expect(main(page)).toContainText('The money came from our other test wallets');
  await expect(main(page)).toContainText('can tell that it is a guest, and that it bought');
  await expect(main(page)).not.toContainText('Strangers');
  await shot(page, '09-result-details');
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
    const given = () => chain.getTransactionCount({ address: account, blockTag: 'pending' });
    // It is noted a moment before it is sent. After a reload between the two, nothing would be waiting for a block yet.
    await expect.poll(given, SOON).toBe(count);
    await page.reload();
    await page.waitForTimeout(1_000);
    expect(await given()).toBe(count);
    const before = await noted();
    expect(before).not.toBeNull();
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
  await expect(title(page, 'The demo price is low right now')).toBeVisible();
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
  await expect(title(page, 'The demo price is low right now')).toBeVisible(SOON);
  await expect(main(page)).toContainText(/It opens again in \d+ minutes/);
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toBeVisible();
  await shot(page, '23-paused-after-the-press');
  await passTime(DROP_SECONDS + 5);
  // It is bought now, and the price rests from what the other one did.
  await expect(main(page)).toContainText('It was low until just now.', SOON);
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
  await gasCosts(page, 20_000_000_000n);
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'The test network is too busy right now')).toBeVisible(SOON);
  await shot(page, '13-fees-too-high');
  // Money that would not last is not even asked for.
  expect(endpoint.asked).toEqual([]);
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
  await expect(page.getByRole('row', { name: /^Protection/ })).toHaveText(/Sealed until the endSealed$/, SOON);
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

/** Two demo rounds, each on a price of its own. The first one closes sooner. */
const twoPrices = async () =>
  [await demoRound(), await demoRound({ sources: [OTHER_FEED], cutoffIn: 5.5 * 86_400 })] as const;

/** Another visitor at the same time, in a browser of their own. */
async function anotherVisitor(browser: Browser) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 390, height: 844 },
  });
  return context.newPage();
}

test('two visitors at once: one lets the price fall, the other still buys, and both collect', async ({
  page,
  browser,
}) => {
  test.setTimeout(170_000);
  const [first, second] = await twoPrices();
  const other = await anotherVisitor(browser);
  await payGuests(page);
  await payGuests(other);
  const one = await buy(page);
  await other.goto('/#/try');
  await hold(other, 'sealing');
  await button(other, 'Buy protection').click();
  await expect(main(other).getByRole('status')).toContainText('Sealing what you buy', SOON);

  await button(page, 'Let the price fall').click();
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
  expect(await droppedUntil(DEPLOYMENT.publicDemoFeed)).toBeGreaterThan(0);
  expect(await droppedUntil(OTHER_FEED)).toBe(0);
  await letGo(other, 'sealing');
  await button(other, 'Let the price fall').click(SOON);
  await expect(title(other, 'The price has fallen')).toBeVisible(SOON);
  expect(await droppedUntil(OTHER_FEED)).toBeGreaterThan(0);
  const two = await guestOf(other);
  expect([await hasJoined(first, one), await hasJoined(second, two)]).toEqual([true, true]);
  expect([await hasJoined(second, one), await hasJoined(first, two)]).toEqual([false, false]);

  await Promise.all([page, other].map((visitor) => expect(title(visitor, 'The price has fallen')).toBeVisible(SOON)));
  await passTime(51);
  const bar = async (visitor: Page) =>
    Number((await main(visitor).locator('.guide__bar span').getAttribute('style'))?.match(/[\d.]+/)?.[0]);
  await expect.poll(async () => Math.min(await bar(page), await bar(other)), SOON).toBeGreaterThan(0.7);
  await passTime(46);
  for (const visitor of [page, other]) {
    await button(visitor, 'Collect').click(SOON);
    await expect(title(visitor, RESULT)).toBeVisible(SOON);
  }
  await other.context().close();
});

test('while one price is low, a guest starts in a round whose price is up', async ({ page }) => {
  test.setTimeout(90_000);
  const [first, second] = await twoPrices();
  await payGuests(page);
  await drop();
  const account = await buy(page);
  expect([await hasJoined(first, account), await hasJoined(second, account)]).toEqual([false, true]);
  await button(page, 'Let the price fall').click();
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
});

test('when the price falls while a guest is sealing, it goes on in a round whose price is up', async ({ page }) => {
  test.setTimeout(120_000);
  const [first, second] = await twoPrices();
  await payGuests(page);
  await page.goto('/#/try');
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(main(page).getByRole('status')).toContainText('Sealing what you buy', SOON);
  await drop();
  await expect(main(page).getByRole('alert')).toHaveText(
    `The price in round ${String(first)} was low, so you go on with round ${String(second)}.`,
    SOON,
  );
  await shot(page, '38-price-low-goes-on');
  // The first price comes back, and that is no reason to go back.
  await passTime(DROP_SECONDS + REST_SECONDS + 10);
  await letGo(page, 'sealing');
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  const account = await guestOf(page);
  expect([await hasJoined(first, account), await hasJoined(second, account)]).toEqual([false, true]);
  expect(await sent(account)).toBe(4);
});

test('a purchase that was refused because the price fell: it goes on in another round, and says who paid the fee', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const [first, second] = await twoPrices();
  const endpoint = await payGuests(page);
  await page.goto('/#/try');
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(main(page).getByRole('status')).toContainText('Sealing what you buy', SOON);
  await chain.setAutomine(false);
  await letGo(page, 'sealing');
  const account = endpoint.asked[0]!;
  await expect
    .poll(() => chain.getTransactionCount({ address: account, blockTag: 'pending' }), SOON)
    .toBe((await sent(account)) + 1);
  // So that the news can be read before it is bought again.
  await hold(page, 'sealing');
  await chain.writeContract({
    address: DEPLOYMENT.publicDemoFeed,
    abi: publicDemoFeedAbi,
    functionName: 'drop',
    account: DEPLOYER,
    gasPrice: 50_000_000_000n,
  });
  await chain.mine({ blocks: 1 });
  await chain.setAutomine(true);
  await expect(main(page).getByRole('alert')).toHaveText(
    `The price in round ${String(first)} was low, so you go on with round ${String(second)}. The purchase was refused, and only the network fee was used. We paid that.`,
    SOON,
  );
  await shot(page, '41-refused-goes-on');
  await letGo(page, 'sealing');
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  expect([await hasJoined(first, account), await hasJoined(second, account)]).toEqual([false, true]);
});

test('with every price low, it counts down to the one that is back up first', async ({ page }) => {
  const [first, second] = await twoPrices();
  await payGuests(page);
  await drop(OTHER_FEED);
  await passTime(300);
  await drop();
  await page.goto(`/#/try/${String(first)}`);
  await expect(title(page, 'The demo price is low right now')).toBeVisible(SOON);
  await expect(main(page)).toContainText(/It opens again in [45] minutes/);
  await passTime(310);
  await button(page, 'Buy protection').click(SOON);
  await expect(page).toHaveURL(new RegExp(`/try/${String(second)}$`), SOON);
});

test('doing it again starts at once where another price is up', async ({ page }) => {
  test.setTimeout(150_000);
  const [, second] = await twoPrices();
  await payGuests(page);
  const account = await buy(page);
  await button(page, 'Let the price fall').click();
  await waitOut(page);
  await button(page, 'Collect').click(SOON);
  await expect(title(page, RESULT)).toBeVisible(SOON);
  await expect(main(page)).not.toContainText('You can do it again');
  // Each half of the headline has a line of its own.
  const line = main(page).locator('.guide__received');
  expect(
    await line.evaluate((one) => one.getBoundingClientRect().height / parseFloat(getComputedStyle(one).fontSize)),
  ).toBeLessThan(1.5);
  await shot(page, '39-again-at-once');
  await button(page, 'Do it again').click();
  await button(page, 'Buy protection').click(SOON);
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  const next = await guestOf(page);
  expect(next).not.toBe(account);
  expect(await hasJoined(second, next)).toBe(true);
});

test('the other demo contracts are listed once, one tap from every page', async ({ page }) => {
  await page.goto('/#/rounds');
  const footer = page.getByRole('contentinfo');
  await expect(footer.getByRole('listitem')).toHaveCount(5);
  await footer.getByRole('link', { name: 'The other demo prices and helpers' }).click();
  await expect(title(page, 'The other demo prices and helpers')).toBeVisible();
  await expect(page).toHaveTitle(/^The other demo prices and helpers/);
  const [{ feed, helper }] = DEPLOYMENT.demoPairs as [(typeof DEPLOYMENT.demoPairs)[number]];
  for (const [name, address] of [
    ['Demo price 2', feed],
    ['Demo helper 2', helper],
  ] as const) {
    await expect(main(page).getByRole('link', { name: `${name} on BscScan` })).toHaveAttribute(
      'href',
      `https://testnet.bscscan.com/address/${address}`,
    );
  }
  await expect(main(page).getByRole('listitem')).toHaveCount(2);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const { SHOTS } = process.env;
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/40-demo-contracts-${String(width)}.png`, fullPage: true });
  }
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

test('a wallet of one’s own connected from a guest screen leaves no guest behind', async ({ page }) => {
  await demoRound();
  const endpoint = await payGuests(page);
  Object.assign(endpoint, { code: 'limit-today', pays: 0n });
  await addWallet(page, (await chain.getAddresses())[15]!, { connected: false });
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'Today’s free runs are used up')).toBeVisible(SOON);
  await button(page, 'Use my own wallet').click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(main(page)).toContainText('Step 1 of 8', SOON);
  await page.getByRole('button', { name: /^Your wallet/ }).click();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  const header = page.getByRole('banner');
  await expect(header.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
  await expect(header.getByRole('button', { name: /guest wallet/i })).toHaveCount(0);
});

test('a new guest wallet in another tab does not take the place of one’s own wallet', async ({ page, context }) => {
  await demoRound();
  await payGuests(page);
  await addWallet(page, (await chain.getAddresses())[15]!, { connected: false });
  await buy(page);
  await page.getByRole('button', { name: /^Your guest wallet/ }).click();
  await page.getByRole('button', { name: 'Leave the guest wallet' }).click();
  await page.goto('/#/positions');
  await page.getByRole('banner').getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  const own = page.getByRole('button', { name: /^Your wallet/ });
  await expect(own).toBeVisible();
  const other = await context.newPage();
  await other.goto('/#/tour');
  await other.evaluate(() => {
    localStorage.setItem('quietcover:guest', `0x${'12'.repeat(32)}`);
  });
  await page.waitForTimeout(1_500);
  await expect(own).toBeVisible();
  await expect(page.getByRole('button', { name: /^Your guest wallet/ })).toHaveCount(0);
});

test('after a new guest wallet in another tab, nothing is bought here without a press', async ({ page, context }) => {
  test.setTimeout(120_000);
  // Three, so that it is not for want of a round that nothing is bought.
  for (const days of [5, 5.5, 5.6]) await demoRound({ cutoffIn: days * 86_400 });
  const endpoint = await payGuests(page);
  const first = await buy(page);
  expect(endpoint.asked).toEqual([first]);
  // As "Do it again" in the other tab: the press is forgotten, and the new wallet takes the place of the old one.
  const other = await context.newPage();
  await other.goto('/#/tour');
  const renew = (key: string) =>
    other.evaluate((next) => {
      localStorage.removeItem('quietcover:guest:press');
      localStorage.setItem('quietcover:guest', next);
    }, key);
  await renew(`0x${'12'.repeat(32)}`);
  await expect(title(page, 'Try it now, without a wallet')).toBeVisible(SOON);
  await page.waitForTimeout(3_000);
  expect(endpoint.asked).toEqual([first]);
  await expect(button(page, 'Buy protection')).toBeVisible();

  // A press here counts for the wallet that is there now, and for no later one.
  await button(page, 'Buy protection').click();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  const second = await guestOf(page);
  expect(second).not.toBe(first);
  expect(endpoint.asked).toEqual([first, second]);
  await renew(`0x${'34'.repeat(32)}`);
  await expect(title(page, 'Try it now, without a wallet')).toBeVisible(SOON);
  await page.waitForTimeout(3_000);
  expect(endpoint.asked).toEqual([first, second]);
});

test('a step that the network refuses is not paid for again without being asked', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  const endpoint = await payGuests(page);
  const address = DEPLOYMENT.demoHelper;
  const code = (await chain.getCode({ address }))!;
  // It refuses whatever it is asked.
  await chain.setCode({ address, bytecode: '0x60006000fd' });
  // Like a real node: a transaction is taken first, and fails later in a block. Mining at once, Hardhat would answer
  // with an error, as if nothing had been sent.
  await chain.setAutomine(false);
  await chain.setIntervalMining({ interval: 1 });
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect.poll(async () => (endpoint.asked[0] ? sent(endpoint.asked[0]) : 0), SOON).toBeGreaterThan(0);
  const [account] = endpoint.asked;
  // Longer than the longest wait between two tries.
  await page.waitForTimeout(12_000);
  expect(await sent(account!)).toBe(1);
  await expect(title(page, 'The network refused it')).toBeVisible();
  await shot(page, '29-refused');
  await chain.setIntervalMining({ interval: 0 });
  await chain.setAutomine(true);
  await chain.setCode({ address, bytecode: code });
  await button(page, 'Try again').click();
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
  expect(await sent(account!)).toBe(5);
});

test('right after a run, the result says when a new one can start, and blames nobody', async ({ page }) => {
  test.setTimeout(120_000);
  await demoRound();
  await demoRound({ cutoffIn: 5.5 * 86_400 });
  await payGuests(page);
  await buy(page);
  await button(page, 'Let the price fall').click();
  await waitOut(page);
  await button(page, 'Collect').click(SOON);
  await expect(title(page, RESULT)).toBeVisible(SOON);
  // The price that this guest let fall is still low.
  await expect(main(page)).toContainText(/You can do it again in \d+ minutes/);
  await expect(button(page, 'Do it again')).toHaveCount(0);
  await expect(main(page).getByRole('link', { name: 'See what everyone else sees' })).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toBeVisible();
  await expect(main(page)).not.toContainText(/someone else/i);
  await shot(page, '30-again-later');
});

test('without a fresh price, it says so and leads on', async ({ page }) => {
  await demoRound();
  await payGuests(page);
  // The feed still says that nobody lowered it, and answers nothing else.
  const nobody = toFunctionSelector('droppedUntil()').slice(2);
  await chain.setCode({
    address: DEPLOYMENT.publicDemoFeed,
    bytecode: `0x60003560e01c63${nobody}1460145760006000fd5b60206000f3`,
  });
  await page.goto('/#/try');
  await expect(title(page, 'There is no fresh price right now')).toBeVisible();
  await expect(main(page)).not.toContainText(/price fall|someone/i);
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toBeVisible();
  await expect(button(page, 'Use my own wallet')).toBeVisible();
  await shot(page, '14-no-price');
});

test('before the purchase, it says in plain sight who can tell what', async ({ page }) => {
  await demoRound();
  await payGuests(page);
  await page.goto('/#/try');
  await expect(
    main(page).getByText(
      'Everyone can tell that a guest buys, but not how much. We can nearly work that out, as the six other wallets in this demo are ours.',
    ),
  ).toBeVisible();
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(main(page)).toContainText('Your browser seals the amounts before they are sent.', SOON);
  await expect(main(page)).not.toContainText('Nobody else can read it');
});

/** Answers for the node that gas costs `price`, in wei. */
const gasCosts = (page: Page, price: bigint) =>
  page.route(RPC_URLS[0], async (route) => {
    const { id, method } = route.request().postDataJSON() as { id: number; method: string };
    if (method !== 'eth_gasPrice') return route.fallback();
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: `0x${price.toString(16)}` } });
  });

test('fees that rise in the middle are waited out', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  await payGuests(page);
  const account = await buy(page);
  await gasCosts(page, 20_000_000_000n);
  await page.reload();
  await button(page, 'Let the price fall').click();
  await expect(title(page, 'The test network is too busy right now')).toBeVisible(SOON);
  expect(await sent(account)).toBe(4);
  await page.unroute(RPC_URLS[0]);
  await expect(title(page, 'The price has fallen')).toBeVisible(SOON);
});

test('a guest wallet that wasted its money on refused steps is told that, and not that fees are high', async ({
  page,
}) => {
  await demoRound();
  const endpoint = await payGuests(page);
  // Something is left of what was paid, but not enough for the whole way.
  endpoint.pays = 10n ** 12n;
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'This guest wallet is used up')).toBeVisible(SOON);
  await expect(main(page)).toContainText('Nothing was bought with it.');
  await expect(button(page, 'Start again with a new one')).toBeVisible();
});

test('money for fees that was sent and does not arrive: it says so, leads on, and goes on when it does', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await demoRound();
  const endpoint = await payGuests(page);
  endpoint.pays = 0n;
  await page.goto('/#/try');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'Our payment has not arrived yet')).toBeVisible({ timeout: 60_000 });
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toBeVisible();
  await expect(button(page, 'Use my own wallet')).toBeVisible();
  await shot(page, '15-payment-late');
  await chain.setBalance({ address: endpoint.asked[0]!, value: 10n ** 18n });
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
});

test('a step that never ends has a way on', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  await payGuests(page);
  // The three minutes that the page gives a step pass in five seconds here.
  await page.addInitScript(() => {
    const wait = window.setTimeout.bind(window);
    window.setTimeout = ((act: () => void, time = 0, ...rest: []) =>
      wait(act, time === 180_000 ? 5_000 : time, ...rest)) as typeof setTimeout;
  });
  await page.goto('/#/try');
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'This takes far too long')).toBeVisible(SOON);
  await shot(page, '31-too-long');
  await button(page, 'Load the page again').click();
  // The page that held it back is gone.
  await expect(title(page, 'Now let the price fall')).toBeVisible(SOON);
});

/** Goes to where too little of the round's time is left for the price to stay low. */
async function almostOver(id: number) {
  const [{ expiry }] = await chain.readContract({
    address: DEPLOYMENT.quietCover,
    abi: quietCoverAbi,
    functionName: 'getRound',
    args: [BigInt(id)],
  });
  await passTime(expiry - Number((await chain.getBlock()).timestamp) - 100);
}

test('giving up a run that still goes says first what is lost', async ({ page }) => {
  test.setTimeout(120_000);
  const id = await demoRound();
  // Still open when the first one is about to end.
  await demoRound({ cutoffIn: 8 * 86_400, expiryIn: 9 * 86_400 });
  await payGuests(page);
  const account = await buy(page);
  await finishClosing(id);
  await almostOver(id);
  await expect(title(page, 'No payout in this round')).toBeVisible(SOON);
  await expect(main(page)).toContainText('this browser forgets this guest wallet and the test money in it');
  await shot(page, '32-no-payout');
  await button(page, 'Give this run up and begin a new one').click();
  await expect(title(page, 'Try it now, without a wallet')).toBeVisible(SOON);
  expect(await guestOf(page)).not.toBe(account);
});

test('with the day’s runs used up, nobody is invited to give up a run that can still be finished', async ({ page }) => {
  test.setTimeout(120_000);
  const id = await demoRound();
  await demoRound({ cutoffIn: 8 * 86_400, expiryIn: 9 * 86_400 });
  const endpoint = await payGuests(page);
  await buy(page);
  endpoint.status = 'limit-visitor';
  await page.reload();
  await finishClosing(id);
  await almostOver(id);
  await expect(title(page, 'No payout in this round')).toBeVisible(SOON);
  await expect(main(page)).toContainText('You can finish when your protection ends.');
  await expect(main(page)).toContainText('You have had today’s free runs');
  await expect(button(page, /^Give this run up/)).toHaveCount(0);
  await expect(main(page)).not.toContainText(/begin (again|a new run)/);
  await shot(page, '36-no-payout-no-more-today');
});

test('a guest wallet that is used up is not replaced where no new one is paid for', async ({ page }) => {
  await demoRound();
  const endpoint = await payGuests(page);
  endpoint.pays = 10n ** 12n;
  await page.goto('/#/try');
  await expect(button(page, 'Buy protection')).toBeVisible();
  endpoint.status = 'limit-today';
  await button(page, 'Buy protection').click();
  // A reload before there is a guest wallet would leave nothing to go on with.
  await expect.poll(() => endpoint.asked.length).toBeGreaterThan(0);
  await page.reload();
  await expect(title(page, 'This guest wallet is used up')).toBeVisible(SOON);
  await expect(main(page)).toContainText('Today’s free runs are used up');
  await expect(button(page, /^Start again/)).toHaveCount(0);
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toBeVisible();
  await expect(button(page, 'Use my own wallet')).toBeVisible();
  await shot(page, '37-used-up-no-more-today');
});

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
]) {
  test(`at ${String(width)}x${String(height)} each new screen stands at its top, with its heading and progress in sight`, async ({
    page,
  }) => {
    test.setTimeout(170_000);
    await page.setViewportSize({ width, height });
    await demoRound();
    await payGuests(page);
    // Each answer takes a moment, as on the real network, so that the screen grows while it is looked at.
    await page.route(RPC_URLS[0], async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      await route.fallback();
    });
    await page.goto('/#/try');
    /** Presses with the page a little down, as a thumb leaves it. */
    const press = async (name: string) => {
      await expect(button(page, name)).toBeVisible(SOON);
      await page.evaluate(() => {
        scrollTo(0, 30);
      });
      await button(page, name).click();
    };
    const inSight = async (name: string | RegExp, said: string | RegExp) => {
      await expect(title(page, name)).toBeVisible(SOON);
      await expect(main(page).getByRole('status')).toContainText(said, SOON);
      await expect(title(page, name)).toBeInViewport({ ratio: 1 });
      await expect(main(page).getByRole('status')).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => scrollY)).toBe(0);
    };
    await hold(page, 'sealing');
    await press('Buy protection');
    await inSight('Buying your protection', 'Sealing what you buy');
    // A screen that comes by itself, while someone looks at the end of the one before.
    await page.evaluate(() => {
      scrollTo(0, document.body.scrollHeight);
    });
    await letGo(page, 'sealing');
    await inSight('Now let the price fall', 'You can press the button now.');
    await hold(page, 'publicAnswer');
    await press('Let the price fall');
    await inSight('The price is falling', 'Starting your protection');
    await letGo(page, 'publicAnswer');
    await inSight('The price has fallen', 'Watching the price for you');
    await waitOut(page);
    await inSight('Your payout is ready', 'You can press the button now.');
    await hold(page, 'opening');
    await press('Collect');
    await inSight('Opening your result', 'Opening it, for you alone');
    await letGo(page, 'opening');
    await expect(title(page, RESULT)).toBeInViewport({ ratio: 1, ...SOON });
    await expect(button(page, 'Do it again').or(main(page).getByText(/You can do it again/))).toBeInViewport();
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });
}

test('a purchase that a drop has just overtaken is refused, and goes on by itself once the price is back up', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await demoRound();
  const endpoint = await payGuests(page);
  await page.goto('/#/try');
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(main(page).getByRole('status')).toContainText('Sealing what you buy', SOON);
  await chain.setAutomine(false);
  await letGo(page, 'sealing');
  const account = endpoint.asked[0]!;
  await expect
    .poll(() => chain.getTransactionCount({ address: account, blockTag: 'pending' }), SOON)
    .toBe((await sent(account)) + 1);
  // It pays more, so it comes first in the block.
  await chain.writeContract({
    address: DEPLOYMENT.publicDemoFeed,
    abi: publicDemoFeedAbi,
    functionName: 'drop',
    account: DEPLOYER,
    gasPrice: 50_000_000_000n,
  });
  await chain.mine({ blocks: 1 });
  await chain.setAutomine(true);
  await expect(title(page, 'The demo price is low right now')).toBeVisible(SOON);
  await expect(main(page)).toContainText('goes on by itself as soon as the price in an open round is back up.');
  expect(await sent(account)).toBe(3);
  await passTime(DROP_SECONDS + 5);
  await expect(title(page, 'The price is going back up')).toBeVisible(SOON);
  expect(await sent(account)).toBe(5);
});

test('while someone else’s fall is too short for a payout, it does not say that the price is back up', async ({
  page,
}) => {
  await demoRound();
  await payGuests(page);
  await buy(page);
  await drop();
  await passTime(DROP_SECONDS - 100);
  await expect(title(page, 'The price is low, but not for long enough')).toBeVisible(SOON);
  await expect(main(page)).toContainText(/The price can fall again in \d+ minutes/);
  await expect(main(page)).not.toContainText('until just now');
  await shot(page, '33-low-too-short');
  await passTime(105);
  await expect(title(page, 'The price is going back up')).toBeVisible(SOON);
  await expect(main(page)).toContainText('It was low until just now.');
});

test('a guest who has had the day’s runs is told so beside the result, with two ways on', async ({ page }) => {
  test.setTimeout(120_000);
  await demoRound();
  const endpoint = await payGuests(page);
  await buy(page);
  await button(page, 'Let the price fall').click();
  await waitOut(page);
  endpoint.status = 'limit-visitor';
  await button(page, 'Collect').click(SOON);
  await expect(title(page, RESULT)).toBeVisible(SOON);
  await expect(main(page)).toContainText('You have had today’s free runs', SOON);
  // The buttons say what can be done instead.
  await expect(main(page)).not.toContainText('or use a wallet of your own');
  // All of it is in sight at once on a usual laptop.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(button(page, 'Use my own wallet')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  // Neither the price nor the next round is what it waits for.
  await expect(main(page)).not.toContainText('You can do it again');
  await expect(button(page, 'Do it again')).toHaveCount(0);
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toBeVisible();
  await expect(button(page, 'Use my own wallet')).toBeVisible();
  await shot(page, '34-no-more-today');
});

test('a step that never ends does not offer a reload as harmless where nothing can be stored', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  await payGuests(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    const wait = window.setTimeout.bind(window);
    window.setTimeout = ((act: () => void, time = 0, ...rest: []) =>
      wait(act, time === 180_000 ? 5_000 : time, ...rest)) as typeof setTimeout;
  });
  await page.goto('/#/try');
  await hold(page, 'sealing');
  await button(page, 'Buy protection').click();
  await expect(title(page, 'This takes far too long')).toBeVisible(SOON);
  await expect(main(page)).not.toContainText('it goes on from there');
  await expect(main(page)).toContainText('you lose this guest wallet');
  await expect(button(page, 'Load the page again')).toHaveCount(0);
  await expect(button(page, 'Begin again')).toHaveClass(/button--quiet/);
  await expect(main(page).getByRole('link', { name: 'See a real run' })).not.toHaveClass(/button--quiet/);
  await shot(page, '35-too-long-nothing-stored');
});

test('on another page, a guest hears why nothing is signed while the fees are too high', async ({ page }) => {
  await demoRound();
  await payGuests(page);
  await buy(page);
  await gasCosts(page, 20_000_000_000n);
  await page.goto('/#/positions');
  const act = main(page).getByRole('button', { name: /^(Get the answer|Drop the demo price)$/ });
  await act.first().click(SOON);
  await expect(main(page).getByRole('alert')).toContainText('fees are higher than a guest wallet pays', SOON);
});
