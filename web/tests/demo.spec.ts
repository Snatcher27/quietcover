// The guided demo and the tour, on a chain that runs on this computer. SHOTS=folder keeps a picture of every step.
import { expect, test, type Page } from '@playwright/test';
import { zeroHash, type Address, type Hex } from 'viem';

import { publicDemoFeedAbi, quietCoverAbi } from '../src/lib/abi.ts';
import { DROP_SECONDS, REST_SECONDS } from '../src/lib/feed.ts';
import {
  chain,
  drop,
  droppedUntil,
  fillRound,
  finishClosing,
  joinAs,
  newAccount,
  openRound,
  openVisitorRound,
  OTHER_FEED,
  passTime,
  prepare,
  send,
  sendJoin,
} from './local/chain.ts';
import { DEPLOYER, DEPLOYMENT, RPC_URLS } from './local/network.ts';
import { countDraws, scene } from './local/scene.ts';
import { breakReads, expectKeptWhileRetrying, isPositionsRead, isWalletRead } from './local/unread.ts';
import { addWallet } from './local/wallet.ts';
import { expectWholeThings } from './local/whole.ts';

const NEW = { lowFor: 90, maxGap: 89 };
const OLD = { lowFor: 120, maxGap: 100 };

const main = (page: Page) => page.getByRole('main');
const button = (page: Page, name: string | RegExp) => main(page).getByRole('button', { name, exact: true });
const title = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name });
const at = (page: Page, step: number) => expect(main(page).getByText(`Step ${String(step)} of 8`)).toBeVisible();
const sent = (address: Address) => chain.getTransactionCount({ address });
/** The page looks again every 15 seconds. */
const SOON = { timeout: 20_000 };

let shots = 0;
/** Every step that is kept as a picture is also looked at on a tall and on a low phone. */
async function shot(page: Page, name: string) {
  await expectWholeThings(page);
  const { SHOTS } = process.env;
  if (!SHOTS) return;
  await page.evaluate(() => {
    scrollTo(0, 0);
  });
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${SHOTS}/${String(++shots).padStart(2, '0')}-${name}.png` });
}

test.use({ viewport: { width: 390, height: 844 } });
let fresh: Hex;
test.beforeEach(async () => {
  fresh = await chain.snapshot();
});
test.afterEach(async () => {
  await chain.revert({ id: fresh });
});

/** A demo round with its last place free. */
async function demoRound(terms = {}) {
  const id = await openVisitorRound({ ...NEW, ...terms });
  await fillRound(id);
  return id;
}

/** Someone who has joined without the page, and how far the round has gone since. */
async function joined(id: number, upTo: 'joined' | 'closing' | 'active') {
  const account = await newAccount();
  await joinAs(account, id, 'buy', 1_000n);
  if (upTo !== 'joined') await send('closeJoining', id);
  if (upTo === 'active') await finishClosing(id);
  return account;
}

const observe = (id: number) => send('observe', id);

for (const terms of [NEW, OLD]) {
  test(`one empty wallet goes from the first page to its payout in exactly 8 transactions (${String(terms.lowFor)} s)`, async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const id = await demoRound(terms);
    const account = await newAccount();
    const wallet = await addWallet(page, account, { connected: false });
    const draws = await countDraws(page);
    const coinIs = (place: string) => expect(scene(page)).toHaveAttribute('data-place', place);
    await page.goto('/');
    await main(page).getByRole('link', { name: 'Try it' }).first().click();

    // Without a wallet, the page offers a guest wallet first. guest.spec.ts goes that way.
    await button(page, 'Use my own wallet').click();
    await page.getByRole('button', { name: 'Test wallet' }).click();

    await at(page, 1);
    await expect(title(page, 'Get free test money')).toBeFocused();
    await expect(main(page)).toContainText(/All 8 steps together cost at most 0\.\d+ tBNB in network fees\./);
    await shot(page, 'step-1');
    await button(page, 'Get test money').click();
    await at(page, 2);
    await expect(title(page, 'Allow the payment')).toBeFocused();
    await shot(page, 'step-2');
    await button(page, 'Allow for one hour').click();
    await at(page, 3);
    await expect(main(page)).toContainText('The six wallets already in this round are ours');
    await coinIs('up');
    await shot(page, 'step-3');
    await page.evaluate(() => {
      Object.assign(window, { sealing: new Promise((resolve) => Object.assign(window, { finishSealing: resolve })) });
    });
    await button(page, 'Seal and join').click();
    await expect(main(page)).toContainText('Sealing in your browser. Usually 5 to 15 seconds.');
    // The picture leaves the processor to the encryption.
    await page.waitForTimeout(300);
    const sofar = await draws();
    await page.waitForTimeout(700);
    expect(await draws()).toBe(sofar);
    // On a screen of another shape it is drawn again, once, so that it is not stretched.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(draws).toBeGreaterThan(sofar);
    await page.waitForTimeout(300);
    const turned = await draws();
    await page.waitForTimeout(700);
    expect(await draws()).toBe(turned);
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, 'step-3-sealing');
    await page.evaluate(() => {
      (window as unknown as { finishSealing: () => void }).finishSealing();
    });
    await at(page, 4);
    await expect(main(page)).toContainText('You are in. Every place is taken');
    await shot(page, 'step-4');
    await button(page, 'Close joining').click();
    await at(page, 5);
    await shot(page, 'step-5');
    await page.evaluate(() => {
      Object.assign(window, { publicAnswer: new Promise((resolve) => Object.assign(window, { answer: resolve })) });
    });
    await button(page, 'Lower the price').click();
    await expect(main(page)).toContainText('Waiting for Zama, about 20 seconds.');
    await coinIs('line');
    await shot(page, 'step-5-waiting-for-zama');
    const before = await draws();
    await page.waitForTimeout(300);
    expect(await draws()).toBeGreaterThan(before);
    await page.evaluate(() => {
      (window as unknown as { answer: () => void }).answer();
    });

    await at(page, 6);
    await expect(title(page, 'Check the price again')).toBeFocused();
    await expect(main(page)).toContainText(/Next check in \d+ seconds/);
    await expect(button(page, 'Check the price')).toHaveCount(0);
    await coinIs('net');
    await shot(page, 'step-6-countdown');
    await passTime(terms === NEW ? 52 : 62);
    await expect(button(page, 'Check the price')).toBeVisible(SOON);
    await expect(main(page)).toContainText(/Confirm within \d+ seconds, or the timer starts again\./);
    await shot(page, 'step-6');
    await button(page, 'Check the price').click();
    await at(page, 7);
    await expect(main(page)).toContainText(/Next check in \d+ seconds/);
    await shot(page, 'step-7-countdown');
    await passTime(terms === NEW ? 46 : 64);
    await expect(button(page, 'Open the payout')).toBeVisible(SOON);
    await shot(page, 'step-7');
    await button(page, 'Open the payout').click();
    await at(page, 8);
    await coinIs('net');
    await shot(page, 'step-8');
    await button(page, 'Collect').click();

    await expect(title(page, 'See what you received')).toBeFocused();
    expect(await sent(account)).toBe(8);
    await shot(page, 'open-the-result');
    await button(page, 'Open my result').click();
    await expect(title(page, 'You paid 20. You received 1,000.')).toBeVisible();
    await expect(page.getByRole('row', { name: /^Received/ })).toHaveText(/1,000Sealed$/);
    await coinIs('back');
    await shot(page, 'result');
    expect((await wallet.asked()).filter((one) => one === 'eth_sendTransaction')).toHaveLength(8);
    await page.getByRole('link', { name: 'See what everyone else sees' }).click();
    await expect(page).toHaveURL(new RegExp(`/public/${String(id)}$`));
  });
}

/** Slows the node down, and notes every step that is shown from now on, however briefly. */
async function watchSteps(page: Page) {
  await page.route(RPC_URLS[0], async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 200 + Math.random() * 600));
    await route.continue().catch(() => undefined);
  });
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => {
      const label = document.querySelector('.guide__at p')?.textContent;
      if (label && label !== seen.at(-1)) seen.push(label);
    }).observe(document, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
}
const steps = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `Step ${String(from + i)} of 8`);

test('with a slow node, no step that is done is ever shown again, from the first to the result', async ({ page }) => {
  test.setTimeout(150_000);
  await demoRound();
  const seen = await watchSteps(page);
  await addWallet(page, await newAccount());
  await page.goto('/#/try');
  const press = (name: string) => button(page, name).click({ timeout: 25_000 });
  await press('Get test money');
  await press('Allow for one hour');
  await press('Seal and join');
  await press('Close joining');
  await press('Lower the price');
  await expect(main(page).getByText('Step 6 of 8')).toBeVisible(SOON);
  await passTime(50);
  await press('Check the price');
  await expect(main(page).getByText('Step 7 of 8')).toBeVisible(SOON);
  await passTime(44);
  await press('Open the payout');
  await press('Collect');
  await press('Open my result');
  await expect(title(page, 'You paid 20. You received 1,000.')).toBeVisible(SOON);
  expect(await seen()).toEqual([...steps(1, 8), 'All steps done']);
});

test('nor on the owner’s word, and changing the choice opens it', async ({ page }) => {
  test.setTimeout(90_000);
  await demoRound();
  const account = await newAccount();
  await prepare(account, 500n, false);
  const seen = await watchSteps(page);
  await addWallet(page, account);
  await page.goto('/#/try');
  const press = (name: string) => button(page, name).click({ timeout: 25_000 });
  await press('I have at least 20, go on');
  await press('Allow for one hour');
  await at(page, 3);
  await press('Change');
  await page.getByLabel(/^How much protection/).fill('2000');
  await press('I have at least 40, go on');
  await press('Seal and join');
  await press('Close joining');
  await expect(main(page).getByText('Step 5 of 8')).toBeVisible(SOON);
  // Step 1 comes back once, because it was asked for.
  expect(await seen()).toEqual([...steps(1, 3), 'Step 1 of 8', ...steps(3, 5)]);
});

test('a reload finds the same step again, at every step', async ({ page }) => {
  test.setTimeout(150_000);
  const id = await demoRound();
  const account = await newAccount();
  await addWallet(page, account);
  await page.goto('/#/try');
  const again = async (step: number) => {
    await at(page, step);
    await page.reload();
    await at(page, step);
  };
  await again(1);
  await button(page, 'Get test money').click();
  await again(2);
  await button(page, 'Allow for one hour').click();
  await again(3);
  await button(page, 'Seal and join').click();
  await again(4);
  await button(page, 'Close joining').click();
  await again(5);
  await button(page, 'Lower the price').click();
  await again(6);
  await passTime(52);
  await page.reload();
  await button(page, 'Check the price').click();
  await again(7);
  await passTime(46);
  await page.reload();
  await button(page, 'Open the payout').click();
  await again(8);
  await button(page, 'Collect').click();
  await expect(title(page, 'See what you received')).toBeVisible();
  await page.reload();
  await expect(title(page, 'See what you received')).toBeVisible();
  expect(await sent(account)).toBe(8);
  await page.goto(`/#/try/${String(id)}`);
  await expect(title(page, 'See what you received')).toBeVisible();
});

test('a reload while a transaction waits never leads to sending it twice', async ({ page }) => {
  await demoRound();
  const account = await newAccount();
  await addWallet(page, account);
  await page.goto('/#/try');
  await at(page, 1);
  await chain.setAutomine(false);
  try {
    await button(page, 'Get test money').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await expect(button(page, 'Get test money')).toBeDisabled();
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await at(page, 2);
  expect(await sent(account)).toBe(1);
});

test('when someone else takes the steps, the page goes on from wherever the round is', async ({ page }) => {
  test.setTimeout(120_000);
  const id = await demoRound();
  const account = await joined(id, 'joined');
  const before = await sent(account);
  await addWallet(page, account);
  await page.goto('/#/try');
  await at(page, 4);
  await send('closeJoining', id);
  await expect(main(page).getByText('Step 5 of 8')).toBeVisible(SOON);
  await expect(main(page)).toContainText('Someone else has done step 4 for this round. You go on from here.');
  await finishClosing(id);
  await drop();
  await observe(id);
  await expect(main(page).getByText('Step 6 of 8')).toBeVisible(SOON);
  await passTime(50);
  await observe(id);
  await expect(main(page).getByText('Step 7 of 8')).toBeVisible(SOON);
  await passTime(46);
  await observe(id);
  // Triggered, and not settled yet.
  await expect(button(page, 'Work out the amounts')).toBeVisible(SOON);
  await send('settle', id);
  await expect(main(page).getByText('Step 8 of 8')).toBeVisible(SOON);
  await button(page, 'Collect').click();
  await expect(title(page, 'See what you received')).toBeVisible();
  expect((await sent(account)) - before).toBe(1);
});

test('someone a moment faster: nothing is sent, and a refusal by the helper is no failure', async ({ page }) => {
  test.setTimeout(90_000);
  const id = await demoRound();
  const account = await joined(id, 'joined');
  const wallet = await addWallet(page, account);
  await page.clock.install();
  await page.goto('/#/try');
  await at(page, 4);
  await page.waitForLoadState('networkidle');
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  await send('closeJoining', id);
  await button(page, 'Close joining').click();
  await page.clock.resume();
  await expect(main(page)).toContainText('The round has moved on in the meantime, so nothing was sent');
  await at(page, 5);
  expect(await wallet.asked()).toEqual([]);

  await finishClosing(id);
  await drop();
  await observe(id);
  await passTime(50);
  await observe(id);
  await passTime(46);
  await page.reload();
  await expect(button(page, 'Open the payout')).toBeVisible();
  // Both are under way, and the other one is mined first.
  await chain.setAutomine(false);
  try {
    await button(page, 'Open the payout').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    const call = { address: DEPLOYMENT.quietCover, abi: quietCoverAbi, args: [BigInt(id)] } as const;
    const fees = { maxPriorityFeePerGas: 10n ** 10n, maxFeePerGas: 10n ** 11n };
    const [other] = await chain.getAddresses();
    await chain.writeContract({ ...call, ...fees, functionName: 'observe', account: other!, gas: 300_000n });
    await chain.writeContract({ ...call, ...fees, functionName: 'settle', account: other!, gas: 15_000_000n });
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await at(page, 8);
  await expect(main(page)).toContainText('Someone else’s transaction did this step, so this one was not needed.');
  await expect(main(page).getByRole('alert')).toHaveCount(0);
});

test('a check that is missed starts the timer again, and the page says so and leads on', async ({ page }) => {
  test.setTimeout(120_000);
  const id = await demoRound();
  const account = await joined(id, 'closing');
  await addWallet(page, account);
  await page.goto('/#/try');
  await button(page, 'Lower the price').click();
  await at(page, 6);
  await passTime(95);
  await expect(title(page, 'Start the timer again')).toBeVisible(SOON);
  await at(page, 5);
  await expect(main(page)).toContainText('The last check is too long ago, so the timer starts again from zero.');
  await shot(page, 'missed-a-check');
  await button(page, 'Check the price').click();
  await at(page, 6);

  // The next one is sent in time, but arrives too late.
  await passTime(52);
  await expect(button(page, 'Check the price')).toBeVisible(SOON);
  await chain.setAutomine(false);
  try {
    await button(page, 'Check the price').click();
    // The time left stays in sight while the wallet asks.
    await expect(page.getByText('Confirm in your wallet.')).toBeVisible();
    await expect(main(page)).toContainText(/Confirm within \d+ seconds/);
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    await passTime(60);
  } finally {
    await chain.setAutomine(true);
  }
  await expect(main(page)).toContainText('so the timer has started again from zero.');
  await at(page, 6);
});

test('a drop that ends too soon is waited out, and then the price can fall again', async ({ page }) => {
  test.setTimeout(120_000);
  const id = await demoRound();
  const account = await joined(id, 'closing');
  await drop();
  await passTime(DROP_SECONDS - 100);
  const wallet = await addWallet(page, account);
  await page.goto('/#/try');
  await at(page, 5);
  await expect(main(page)).toContainText(/The price can fall again in 3 minutes \d+ seconds/);
  await expect(main(page)).toContainText('Someone else has just lowered the demo price');
  await expect(button(page, 'Lower the price')).toHaveCount(0);
  await shot(page, 'waiting-for-the-next-drop');
  await passTime(100 + REST_SECONDS);
  await page.reload();
  await expect(main(page)).toContainText(/The price can fall again in \d seconds?|This starts your protection/);
  await button(page, 'Lower the price').click(SOON);
  await at(page, 6);
  expect((await wallet.asked()).length).toBe(1);

  await passTime(DROP_SECONDS);
  await page.reload();
  await expect(title(page, 'The price is going back up')).toBeVisible();
  await passTime(REST_SECONDS + 5);
  await page.reload();
  await expect(title(page, 'Let the price fall again')).toBeVisible();
  await button(page, 'Lower the price').click();
  await at(page, 6);
});

test('without time for a payout, the round is finished at its end, and the premium is spent', async ({ page }) => {
  test.setTimeout(90_000);
  const id = await demoRound();
  const account = await joined(id, 'active');
  const wallet = await addWallet(page, account);
  const [{ expiry }] = await chain.readContract({
    address: DEPLOYMENT.quietCover,
    abi: quietCoverAbi,
    functionName: 'getRound',
    args: [BigInt(id)],
  });
  await passTime(expiry - Number((await chain.getBlock()).timestamp) - 100);
  // A signature that opens amounts is dated by the device, and Zama's network compares it with the chain.
  await page.clock.setSystemTime(Number((await chain.getBlock()).timestamp) * 1_000);
  await page.goto('/#/try');
  await expect(title(page, 'No payout in this round')).toBeVisible();
  await expect(main(page)).toContainText(/Protection ends in 1 minute/);
  await passTime(200);
  await page.reload();
  await expect(title(page, 'Protection has ended')).toBeVisible();
  await button(page, 'Work out the amounts').click();
  await expect(main(page)).toContainText('The round ended without a payout.');
  await button(page, 'Collect').click();
  await button(page, 'Open my result').click();
  await expect(title(page, 'You paid 20. You received 0.')).toBeVisible();
  expect((await wallet.asked()).filter((one) => one === 'eth_sendTransaction')).toHaveLength(2);
});

test('when the last place goes to someone else, the page moves to the next round with the choice kept', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const first = await demoRound();
  const second = await demoRound({ cutoffIn: 5.5 * 86_400 });
  const account = await newAccount();
  const wallet = await addWallet(page, account);
  await page.goto(`/#/try/${String(first)}`);
  await main(page).getByText('Change', { exact: true }).click();
  await page.getByRole('radio', { name: 'Invest' }).check();
  await page.getByLabel(/^How much to invest/).fill('250');
  await button(page, 'Get test money').click();
  await button(page, 'Allow for one hour').click();
  await at(page, 3);
  await joinAs(await newAccount(), first, 'invest', 10n);
  await expect(page.getByRole('alert')).toContainText(
    `Round ${String(first)} takes no more joins, so you go on with round ${String(second)}.`,
    SOON,
  );
  await expect(page).toHaveURL(new RegExp(`/try/${String(second)}$`));
  await expect(main(page)).toContainText('You invest 250.');
  await shot(page, 'moved-to-the-next-round');
  await button(page, 'Seal and join').click();
  await at(page, 4);
  expect(await wallet.asked()).toHaveLength(3);
});

test('a round on another price: money, the fall and the checks are its own, and a drop elsewhere moves nobody', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const first = await demoRound();
  const second = await demoRound({ sources: [OTHER_FEED], cutoffIn: 5.5 * 86_400 });
  const account = await newAccount();
  await addWallet(page, account);
  await page.goto(`/#/try/${String(first)}`);
  await button(page, 'Get test money').click();
  await button(page, 'Allow for one hour').click();
  await at(page, 3);
  await drop();
  await expect(page.getByRole('alert')).toContainText(
    `The price in round ${String(first)} was low, so you go on with round ${String(second)}.`,
    SOON,
  );
  await expect(page).toHaveURL(new RegExp(`/try/${String(second)}$`));
  await shot(page, 'price-low-goes-on');
  await button(page, 'Seal and join').click();
  await at(page, 4);
  await button(page, 'Close joining').click();
  const before = await droppedUntil(DEPLOYMENT.publicDemoFeed);
  await button(page, 'Lower the price').click();
  await at(page, 6);
  expect(await droppedUntil(OTHER_FEED)).toBeGreaterThan(0);
  expect(await droppedUntil(DEPLOYMENT.publicDemoFeed)).toBe(before);
  expect(await sent(account)).toBe(5);
});

for (const why of ['low', 'taken'] as const) {
  test(`a join refused because its round is ${why}: the page says that it cost a fee, and goes on in another round`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const first = await demoRound();
    const second = await demoRound({ sources: [OTHER_FEED], cutoffIn: 5.5 * 86_400 });
    const account = await newAccount();
    await addWallet(page, account);
    await page.goto(`/#/try/${String(first)}`);
    await button(page, 'Get test money').click();
    await button(page, 'Allow for one hour').click();
    await at(page, 3);
    const rival = await newAccount();
    await prepare(rival, 10_000n);
    await chain.setAutomine(false);
    try {
      await button(page, 'Seal and join').click();
      await expect(page.getByText('Waiting for the network.')).toBeVisible(SOON);
      // It is mined first.
      const fees = { maxPriorityFeePerGas: 10n ** 10n, maxFeePerGas: 10n ** 11n };
      if (why === 'low') {
        const call = { address: DEPLOYMENT.publicDemoFeed, abi: publicDemoFeedAbi, functionName: 'drop' } as const;
        await chain.writeContract({ ...call, ...fees, account: DEPLOYER, gas: 80_000n });
      } else {
        await sendJoin(rival, first, 'invest', 10n, fees);
      }
    } finally {
      await chain.mine({ blocks: 1 });
      await chain.setAutomine(true);
    }
    await expect(page).toHaveURL(new RegExp(`/try/${String(second)}$`), SOON);
    await expect(main(page).getByRole('alert')).toHaveText(
      `${why === 'low' ? `The price in round ${String(first)} was low` : `Round ${String(first)} takes no more joins`}, so you go on with round ${String(second)}. Your join was refused, and only the network fee was used.`,
    );
    await expect(main(page)).not.toContainText(/nothing was charged/i);
    await expect(main(page)).not.toContainText('You are not in this round');
    expect(await sent(account)).toBe(3);
    await shot(page, `refused-${why}`);
    // A later transaction does not take it back.
    await button(page, 'Seal and join').click();
    await at(page, 4);
    expect(await sent(account)).toBe(4);
  });
}

/** Someone with money and permission, in front of step 3 of round `id`. */
async function readyToJoin(page: Page, id: number) {
  const account = await newAccount();
  await prepare(account, 10_000n);
  await addWallet(page, account);
  await page.goto(`/#/try/${String(id)}`);
  await main(page)
    .getByRole('button', { name: /^I have at least/ })
    .click();
  await at(page, 3);
  return account;
}

test('after a refused join and two moves, nothing is said about a round that it was not sent to', async ({ page }) => {
  test.setTimeout(120_000);
  const first = await openVisitorRound(NEW);
  const wallets = await fillRound(first);
  const second = await demoRound({ sources: [OTHER_FEED], cutoffIn: 5.3 * 86_400 });
  // The chain has too few accounts for six more.
  const third = await openVisitorRound({ ...NEW, sources: [OTHER_FEED], cutoffIn: 5.5 * 86_400 });
  for (const one of wallets) await joinAs(one, third, 'invest', 1_000n);
  const account = await readyToJoin(page, first);
  await chain.setAutomine(false);
  try {
    await button(page, 'Seal and join').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible(SOON);
    const call = { address: DEPLOYMENT.publicDemoFeed, abi: publicDemoFeedAbi, functionName: 'drop' } as const;
    const fees = { maxPriorityFeePerGas: 10n ** 10n, maxFeePerGas: 10n ** 11n };
    await chain.writeContract({ ...call, ...fees, account: DEPLOYER, gas: 80_000n });
  } finally {
    await chain.mine({ blocks: 1 });
    await chain.setAutomine(true);
  }
  await expect(main(page).getByRole('alert')).toContainText('Your join was refused, and only the network fee', SOON);
  await expect(page).toHaveURL(new RegExp(`/try/${String(second)}$`));

  await joinAs(wallets[0], second, 'invest', 10n);
  await expect(page).toHaveURL(new RegExp(`/try/${String(third)}$`), SOON);
  await expect(main(page).getByRole('alert')).toHaveText([
    `Round ${String(second)} takes no more joins, so you go on with round ${String(third)}.`,
  ]);
  await expect(main(page)).not.toContainText('You are not in this round');
  await expect(main(page)).not.toContainText(/nothing was charged/i);
  await shot(page, 'moved-twice');
  const before = await sent(account);
  await button(page, 'Seal and join').click();
  await at(page, 4);
  expect(await sent(account)).toBe(before + 1);
});

test('a join that may have been sent is still told of in the next round, and nobody says that it was free', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const first = await demoRound();
  const second = await demoRound({ cutoffIn: 5.5 * 86_400 });
  await readyToJoin(page, first);
  await page.evaluate(() => {
    const { testWallet } = window as unknown as { testWallet: { refuses: string[] } };
    // Nothing is sent, and what went wrong is not said.
    testWallet.refuses = {
      includes: (method: string) => {
        if (method === 'eth_sendTransaction') throw new Error('Internal error');
        return false;
      },
    } as unknown as string[];
  });
  await button(page, 'Seal and join').click();
  await expect(main(page)).toContainText('It is not clear whether that was sent', SOON);
  await joinAs(await newAccount(), first, 'invest', 10n);
  await expect(page).toHaveURL(new RegExp(`/try/${String(second)}$`), SOON);
  await expect(main(page)).toContainText(
    `Round ${String(first)} takes no more joins, so you go on with round ${String(second)}.`,
  );
  await expect(main(page)).toContainText('It is not clear whether that was sent');
  await expect(main(page)).not.toContainText(/nothing was charged|paid nothing/i);
  await shot(page, 'unclear-goes-on');
});

test('money from another helper: a wallet that starts on another price gets it too', async ({ page }) => {
  const id = await demoRound({ sources: [OTHER_FEED] });
  await addWallet(page, await newAccount());
  await page.goto(`/#/try/${String(id)}`);
  await button(page, 'Get test money').click();
  await at(page, 2);
});

test('money that may be too little is not passed over: more is offered, or its owner says that it is enough', async ({
  page,
}) => {
  await demoRound();
  const account = await newAccount();
  await prepare(account, 5n, false);
  await addWallet(page, account);
  await page.goto('/#/try');
  await at(page, 1);
  await expect(main(page)).toContainText('You have some, but how much is sealed, also to this page.');
  await shot(page, 'step-1-with-money');
  // The word is given for one choice. Another one asks again.
  await button(page, 'I have at least 20, go on').click();
  await button(page, 'Allow for one hour').click();
  await at(page, 3);
  await expect(main(page)).toContainText('You said that you have at least 20. With less, nothing is charged');
  await shot(page, 'step-3-on-your-word');
  await button(page, 'Change').click();
  await at(page, 1);
  await button(page, 'I have at least 20, go on').click();
  await button(page, 'Seal and join').click();
  await at(page, 4);
  await expect(main(page)).toContainText('counts if this wallet had enough to pay');
  await expect(main(page)).not.toContainText('You are in');
  await shot(page, 'step-4-in-doubt');
});

test('a request for money that was refused does not count as money', async ({ page }) => {
  await demoRound();
  const account = await newAccount();
  await prepare(account, 5n);
  const wallet = await addWallet(page, account);
  await page.goto('/#/try');
  await wallet.refuse('eth_sendTransaction');
  await button(page, 'Get test money').click();
  await expect(main(page)).toContainText('You said no in your wallet, so nothing was sent.');
  await at(page, 1);
  await wallet.refuse();
  // Once it has arrived, there is enough whatever was there before, and the permission is still good.
  await button(page, 'Get test money').click();
  await at(page, 3);
  await expect(main(page)).not.toContainText('You said that you have');
  await button(page, 'Seal and join').click();
  await expect(main(page)).toContainText('You are in. Every place is taken');
});

test('money that never arrived, or was spent since, is offered again, also when the permission has ended', async ({
  page,
}) => {
  const id = await openRound();
  await demoRound();
  const account = await newAccount();
  await prepare(account, 5n, false);
  await addWallet(page, account);
  await page.goto('/#/try');
  await at(page, 1);
  await chain.setAutomine(false);
  try {
    await button(page, 'Get test money').click();
    await expect(page.getByText('Waiting for the network.')).toBeVisible();
    const note = () => page.evaluate((key) => localStorage.getItem(key), `quietcover:pending:${account.toLowerCase()}`);
    await expect.poll(note).toContain('nonce');
    const { hash } = JSON.parse((await note())!) as { hash: Hex };
    await chain.dropTransaction({ hash });
    await expect.poll(note, SOON).toContain('missingSince');
    await page.clock.install({ time: Date.now() + 61_000 });
    await page.reload();
    await button(page, 'Stop waiting').click();
  } finally {
    await chain.setAutomine(true);
  }
  await at(page, 1);
  await button(page, 'Get test money').click();
  await button(page, 'Allow for one hour').click();
  await at(page, 3);
  // The permission ends, and the money is still there.
  await passTime(3_600);
  await page.reload();
  await at(page, 2);
  // The money is spent in a round that is not one of the demo's.
  await joinAs(account, id, 'invest', 10_000n, 1n);
  await page.reload();
  await at(page, 1);
});

test('without time for a payout, cover starts without the promise of one', async ({ page }) => {
  const id = await demoRound();
  const account = await joined(id, 'closing');
  const { expiry } = await chain
    .readContract({ address: DEPLOYMENT.quietCover, abi: quietCoverAbi, functionName: 'getRound', args: [BigInt(id)] })
    .then(([terms]) => terms);
  await passTime(expiry - Number((await chain.getBlock()).timestamp) - 130);
  await addWallet(page, account);
  await page.goto('/#/try');
  await expect(title(page, 'Start protection')).toBeVisible();
  await expect(main(page)).toContainText('Too little time is left for a payout.');
  await expect(main(page)).not.toContainText(/price then falls|lowers the demo price/);
  await button(page, 'Start protection').click();
  await expect(title(page, 'No payout in this round')).toBeVisible();
});

test('without an open round, the page says so and offers the tour, before and after connecting', async ({ page }) => {
  const id = await openVisitorRound(NEW);
  // Not one of the wallets that fill the round.
  await addWallet(page, (await chain.getAddresses())[15]!, { connected: false });
  await page.goto('/#/try');
  await expect(title(page, 'No demo round is open right now')).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'See a real run' })).toHaveAttribute('href', '#/tour');
  await main(page).getByText('Have you begun the demo already?').click();
  await button(page, 'Connect wallet').click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(page.getByRole('button', { name: /^Your wallet/ })).toBeVisible();
  await expect(title(page, 'No demo round is open right now')).toBeVisible();
  await expect(main(page).getByRole('link', { name: 'See how it works' })).toHaveAttribute('href', '#/tour');
  await shot(page, 'no-round-open');
  await fillRound(id);
  await expect(main(page).getByText('Step 1 of 8')).toBeVisible(SOON);
});

test('saying no in the wallet is no error, and the same step can be tried again', async ({ page }) => {
  await demoRound();
  const account = await newAccount();
  const wallet = await addWallet(page, account);
  await page.goto('/#/try');
  await at(page, 1);
  await wallet.refuse('eth_sendTransaction');
  await button(page, 'Get test money').click();
  await expect(main(page)).toContainText('You said no in your wallet, so nothing was sent.');
  await expect(main(page).getByRole('alert')).toHaveCount(0);
  await at(page, 1);
  await wallet.refuse();
  await button(page, 'Get test money').click();
  await button(page, 'Allow for one hour').click();
  await at(page, 3);
  await wallet.refuse('eth_sendTransaction');
  await button(page, 'Seal and join').click();
  await expect(main(page)).toContainText('You said no in your wallet, so nothing was sent.');
  await expect(main(page)).toContainText('You buy 1,000 of protection for 20.');
  await wallet.refuse();
  await button(page, 'Seal and join').click();
  await at(page, 4);
  await wallet.refuse('eth_sendTransaction');
  await button(page, 'Close joining').click();
  await expect(main(page)).toContainText('You said no in your wallet, so nothing was sent.');
  await at(page, 4);
});

test('a wallet without tBNB is led to the bot, and goes on when the money arrives', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await demoRound();
  const account = await newAccount();
  const balance = await chain.getBalance({ address: account });
  await chain.setBalance({ address: account, value: 0n });
  await addWallet(page, account);
  await page.goto('/#/try');
  await expect(title(page, 'Get a little tBNB')).toBeVisible();
  await expect(main(page)).toContainText('@bnbchain_official_bot');
  await expect(main(page)).toContainText(account);
  await shot(page, 'before-tbnb');
  await button(page, 'Copy my address').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(account);
  await expect(main(page).getByRole('link', { name: 'How to reach the bot' })).toHaveAttribute(
    'href',
    'https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/',
  );
  await chain.setBalance({ address: account, value: balance });
  await expect(main(page).getByText('Step 1 of 8')).toBeVisible(SOON);
});

test('after one unclear error of the wallet, the single button for money is offered again first', async ({ page }) => {
  await demoRound();
  await addWallet(page, await newAccount());
  await page.goto('/#/try');
  await at(page, 1);
  await page.evaluate(() => {
    const { testWallet } = window as unknown as { testWallet: { refuses: string[] } };
    // Nothing is sent, and what went wrong is not said.
    testWallet.refuses = {
      includes: (method: string) => {
        if (method === 'eth_sendTransaction') throw new Error('Internal error');
        return false;
      },
    } as unknown as string[];
  });
  await button(page, 'Get test money').click();
  await expect(main(page).getByRole('alert')).toBeVisible();
  await expect(button(page, 'Get test money')).toBeEnabled();
  await button(page, 'Get test money').click();
  await expect(button(page, 'Get 10,000 test USDC')).toBeVisible();
});

for (const [what, isMeant] of [
  ['positions', isPositionsRead],
  ['wallet', isWalletRead],
] as const) {
  test(`trying again to read the ${what} keeps the message and the focus, and then shows the step reached by then`, async ({
    page,
  }) => {
    const id = await demoRound();
    const account = await newAccount();
    await addWallet(page, account);
    const reads = await breakReads(page, isMeant);
    await page.goto('/#/try');
    await expect(main(page).getByRole('alert')).toContainText('state could not be read');
    await joinAs(account, id, 'buy', 1_000n);
    await expectKeptWhileRetrying(page, 'Your wallet’s state could not be read', reads);
    await at(page, 4);
  });
}

test('if the test money cannot be had in one go, the three direct steps take over', async ({ page }) => {
  await demoRound();
  const account = await newAccount();
  await addWallet(page, account);
  await chain.setCode({ address: DEPLOYMENT.demoHelper, bytecode: '0xfe' });
  // As slow as a real one. The page reads everything again after an unclear error, and must not lose count meanwhile.
  await page.route(RPC_URLS[0], async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.continue().catch(() => undefined);
  });
  await page.goto('/#/try');
  await button(page, 'Get test money').click();
  // This node calls the first failure an error, and the page cannot tell yet what it means.
  await button(page, 'Get test money').click();
  await button(page, 'Get 10,000 test USDC').click();
  await button(page, 'Allow 10,000').click();
  await button(page, 'Make 10,000 private').click();
  await at(page, 2);
});

test('while the price is low nobody can join: the page counts down, and goes on by itself', async ({ page }) => {
  await demoRound();
  const wallet = await addWallet(page, await newAccount());
  await drop();
  await page.goto('/#/try');
  await button(page, 'Get test money').click();
  await button(page, 'Allow for one hour').click();
  await expect(title(page, 'Joining is paused')).toBeVisible();
  await expect(main(page)).toContainText(/Joining opens again in \d+ minutes/);
  await shot(page, 'step-3-paused');
  await passTime(DROP_SECONDS + 5);
  await expect(button(page, 'Seal and join')).toBeVisible(SOON);
  expect(await wallet.asked()).toHaveLength(2);
});

test('nothing about the choice is kept or written, and another account never sees it', async ({ page }) => {
  await demoRound();
  const [first, second] = [await newAccount(), (await chain.getAddresses())[15]!];
  const written: string[] = [];
  page.on('console', (message) => written.push(message.text()));
  const wallet = await addWallet(page, first);
  await page.goto('/#/try');
  await main(page).getByText('Change', { exact: true }).click();
  await page.getByRole('radio', { name: 'Invest' }).check();
  await page.getByLabel(/^How much to invest/).fill('4321.5');
  await expect(main(page)).toContainText('You invest 4,321.5.');
  await expect(main(page)).toContainText('You can lose money');
  const kept = await page.evaluate(() =>
    JSON.stringify([location.href, document.title, Object.entries(localStorage), Object.entries(sessionStorage)]),
  );
  for (const text of [kept, ...written]) expect(text).not.toMatch(/4,?321|\bbuy\b|\binvest\b/i);
  await wallet.switchTo(second);
  await expect(main(page)).toContainText('You buy 1,000 of protection for 20.');
});

test('someone who leaves half way finds the way back on the other pages', async ({ page }) => {
  const id = await demoRound();
  await addWallet(page, await joined(id, 'closing'));
  const back = page.getByRole('link', { name: 'Continue the demo' });
  for (const path of ['/#/', '/#/positions', '/#/public', `/#/join/${String(id)}`]) {
    await page.goto(path);
    await expect(back.first()).toHaveAttribute('href', `#/try/${String(id)}`);
  }
  await back.first().click();
  await at(page, 5);
});

for (const width of [320, 390, 1280]) {
  test(`at ${String(width)} px every page of the demo and the tour fits, and the button is in view`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await demoRound();
    await addWallet(page, await newAccount());
    const fits = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    await page.goto('/#/try');
    await expect(button(page, 'Get test money')).toBeInViewport({ ratio: 1 });
    await fits();
    await main(page).getByText('Change', { exact: true }).click();
    await main(page).getByText('What happens here?').click();
    await fits();
    await page.goto('/#/tour');
    for (let screen = 1; screen <= 5; screen++) {
      const next = main(page).getByRole('link', { name: screen < 5 ? 'Next' : 'Try it yourself' });
      await expect(next).toBeInViewport({ ratio: 1 });
      await fits();
      if (screen < 5) await next.click();
    }
  });
}

test('the tour goes on and back with the keyboard, and uses our recorded copy when the node is down', async ({
  page,
}) => {
  await page.route(RPC_URLS[0], (route) => route.abort());
  await page.goto('/#/tour');
  await expect(title(page, 'Buying protection shows everyone what you fear')).toBeVisible();
  const next = main(page).getByRole('link', { name: 'Next' });
  for (const name of ['QuietCover seals it first', 'What the world sees instead']) {
    await next.focus();
    await page.keyboard.press('Enter');
    await expect(title(page, name)).toBeVisible();
    await expect(main(page)).toBeFocused();
  }
  await expect(main(page)).toContainText('Our copy: BNB testnet has not answered yet.');
  await expect(main(page)).toContainText('0xb2b2b2b2');
  await page.goBack();
  await expect(title(page, 'QuietCover seals it first')).toBeVisible();
  await page.goto('/#/tour/9');
  await expect(page).toHaveURL(/tour$/);
});

test('the tour shows the references that the chain holds', async ({ page }) => {
  // The example of this build is the first buyer of the fourth round.
  for (let i = 0; i < 3; i++) await openVisitorRound(NEW);
  const id = await demoRound();
  expect(id).toBe(3);
  const [who] = await chain.getAddresses();
  const [, cover] = await chain.readContract({
    address: DEPLOYMENT.quietCover,
    abi: quietCoverAbi,
    functionName: 'getPosition',
    args: [BigInt(id), who!],
  });
  expect(cover).not.toBe(zeroHash);
  await page.goto('/#/tour/3');
  await expect(main(page)).toContainText('Read from BNB testnet just now.');
  await expect(main(page)).toContainText(cover.slice(0, 10));
});
