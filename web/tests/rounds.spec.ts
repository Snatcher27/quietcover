import { expect, test, type Page } from '@playwright/test';

import { showDetails } from './local/details.ts';
import { countDraws, scene } from './local/scene.ts';
import { expectWholeThings } from './local/whole.ts';
import { answerRpc, SOURCES, type MockState } from './mockChain.ts';

const NOW = 1_800_000_000;
const HOUR = 3_600;
const WALLET = '0x00000000000000000000000000000000000000A1';

const liveRound = { cutoff: NOW + 48 * HOUR, expiry: NOW + 96 * HOUR, participants: 4 };
const demoRound = {
  cutoff: NOW - 1_200,
  expiry: NOW + 1_800,
  source: SOURCES.demo,
  phase: 2,
  participants: 7,
  lowSince: NOW - 100,
  lastReading: NOW - 10,
};

const chain = (): MockState => ({
  block: 1_000n,
  time: NOW,
  rounds: [liveRound, demoRound],
  prices: {
    [SOURCES.chainlink]: { price8: 99_920_070n, updatedAt: NOW - 2 * HOUR },
    [SOURCES.demo]: { price8: 95_000_000n, updatedAt: NOW - 60 },
  },
});

/** Sends every request to the mocked chain. While `down.now` is true, the nodes do not answer. */
async function mock(page: Page, state: MockState, down = { now: false }) {
  await page.route(/bsc-testnet/, async (route) => {
    if (down.now) return route.abort();
    const body = route.request().postDataJSON() as { id: number; method: string; params: unknown };
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { jsonrpc: '2.0', id: body.id, result: answerRpc(state, body.method, body.params) },
    });
  });
}

/** A wallet extension that announces itself, on Ethereum until asked to switch. */
async function addWallet(page: Page, { refuses = false } = {}) {
  await page.addInitScript(
    ({ address, refuses }) => {
      let chainId = '0x1';
      const listeners: Record<string, ((value: unknown) => void)[]> = {};
      const provider = {
        on: (name: string, listener: (value: unknown) => void) => (listeners[name] ??= []).push(listener),
        removeListener: () => undefined,
        // A wallet's failures arrive as rejections.
        // eslint-disable-next-line @typescript-eslint/require-await
        request: async ({ method, params }: { method: string; params?: [{ chainId: string }] }) => {
          if (method === 'eth_requestAccounts' || method === 'wallet_requestPermissions') {
            if (refuses) throw Object.assign(new Error('User rejected'), { code: 4001 });
          }
          // As real wallets do, share the address only once the person has agreed to it.
          if (method === 'eth_accounts') return localStorage.getItem('test-wallet-allowed') ? [address] : [];
          if (method === 'eth_requestAccounts') {
            localStorage.setItem('test-wallet-allowed', 'yes');
            return [address];
          }
          if (method === 'wallet_requestPermissions') {
            localStorage.setItem('test-wallet-allowed', 'yes');
            return [
              { parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [address] }] },
            ];
          }
          if (method === 'eth_chainId') return chainId;
          if (method === 'wallet_switchEthereumChain') {
            chainId = params![0].chainId;
            listeners.chainChanged?.forEach((listener) => {
              listener(chainId);
            });
            return null;
          }
          throw Object.assign(new Error(method), { code: 4200 });
        },
      };
      const detail = Object.freeze({
        info: { uuid: 'test', name: 'Test wallet', rdns: 'test.wallet', icon: 'data:image/svg+xml,<svg/>' },
        provider,
      });
      const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
      window.addEventListener('eip6963:requestProvider', announce);
      announce();
    },
    { address: WALLET, refuses },
  );
}

const round = (page: Page, id: number) => page.getByRole('article', { name: new RegExp(`^Round ${String(id)}:`) });

for (const width of [1280, 390]) {
  test(`at ${String(width)} px the list loads without a wallet and never scrolls sideways`, async ({ page }) => {
    await showDetails(page);
    await page.setViewportSize({ width, height: 850 });
    await mock(page, chain());
    await page.goto('/#/rounds');

    const live = round(page, 0);
    await expect(live).toContainText('USDT at or below $0.97 for 10 minutes');
    await expect(live).toContainText('Open to join');
    await expect(live).toContainText('2% of your protection');
    await expect(live).toContainText('4 of 20');
    await expect(live).toContainText('$0.9992007');
    await expect(live).toContainText('Fresh. Updated 2 hours 0 minutes ago');
    await expect(live).toContainText('This round relies on one source, Chainlink.');
    await expect(live).not.toContainText('Demo price');
    await expect(live.getByRole('link', { name: 'Join round 0' })).toHaveAttribute('href', '#/join/0');

    await expect(live).toContainText('A drop that starts after 19 Jan 2027, 07:50 UTC is too late to pay out.');

    const demo = round(page, 1);
    await expect(demo).toContainText('Protection is running');
    await expect(demo.getByRole('link', { name: /^Join/ })).toHaveCount(0);
    await expect(demo.locator('.line__price .price')).toHaveText('$0.95Demo price');
    await expect(demo).toContainText(
      'Running: low for 1 minute 30 seconds of the 10 minutes needed, at the last check.',
    );
    await expect(demo.getByText('Sealed', { exact: true })).toHaveCount(2);

    const [content, view] = await page.evaluate(
      () => [document.documentElement.scrollWidth, window.innerWidth] as const,
    );
    expect(content).toBeLessThanOrEqual(view);
  });
}

test('nodes that never answer lead to a retry message within 20 seconds', async ({ page }) => {
  await page.route(/bsc-testnet/, () => undefined);
  await page.goto('/#/rounds');
  await expect(page.getByRole('alert')).toContainText('The rounds could not be loaded', { timeout: 20_000 });
});

test('retrying after a failed first load keeps the message and the focus until there is an answer', async ({
  page,
}) => {
  const down = { now: true };
  await mock(page, chain(), down);
  await page.goto('/#/rounds');
  const button = page.getByRole('alert').getByRole('button');
  await expect(button).toHaveText('Try again');
  await page.unrouteAll();
  await page.route(/bsc-testnet/, () => undefined);
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('Trying again');
  await expect(button).toBeFocused();
});

test('the public view keeps its message, our own record and the focus while it tries again', async ({ page }) => {
  const down = { now: true };
  await mock(page, chain(), down);
  await page.goto('/#/public');
  const button = page.getByRole('alert').getByRole('button');
  await expect(button).toHaveText('Try again');
  const copy = page.getByRole('region', { name: 'Until then, a record of our own' });
  await expect(copy).toBeVisible();
  await page.unrouteAll();
  await page.route(/bsc-testnet/, () => undefined);
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('Trying again');
  await expect(button).toBeFocused();
  await expect(copy).toBeVisible();
  await expect(page.getByText('Reading the round')).toHaveCount(0);
});

for (const width of [390, 1280]) {
  test(`at ${String(width)} px the record reads as a table with each value under its side, and each row named once`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mock(page, chain(), { now: true });
    await page.goto('/#/public');
    const table = page.getByRole('region', { name: 'Until then, a record of our own' }).getByRole('table');
    await expect(table).toMatchAriaSnapshot(`
      - table:
        - rowgroup:
          - row:
            - cell
            - columnheader /^Everyone sees/
            - columnheader /^Its owner sees/
        - rowgroup:
          - row /^Wallet 0x\\w{40} 0x\\w{4}…\\w{4}$/:
            - rowheader "Wallet"
            - cell /^0x\\w{40}$/
            - cell /^0x\\w{4}…\\w{4}$/
          - row /^Joined/:
            - rowheader "Joined"
            - cell /in this transaction$/
            - cell /^\\d+ \\w+ \\d+, [^ ]+ [^ ]+$/
          - row /^Side/:
            - rowheader "Side"
            - cell "Cannot be told from the next two values"
            - cell /^(Buyer|Investor)$/
          - row /^Protection asked for/:
            - rowheader "Protection asked for"
            - cell /^A reference, 0x/
            - cell /^[\\d,.]+ test USDC$/
    `);
    // Every row has as many cells as the head, or a reader would put values under the wrong side.
    for (const row of await table.getByRole('row').all()) {
      await expect(row.locator(':is(th, td)').and(row.locator(':visible'))).toHaveCount(3);
    }
  });
}

test('a failed RPC shows a retry message, and trying again loads the rounds', async ({ page }) => {
  const down = { now: true };
  await mock(page, chain(), down);
  await page.goto('/#/rounds');
  await expect(page.getByRole('alert')).toContainText('The rounds could not be loaded');
  await expect(page.getByRole('article')).toHaveCount(0);
  down.now = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(round(page, 0)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('while the first answer is awaited, no numbers are shown', async ({ page }) => {
  await page.route(/bsc-testnet/, () => undefined);
  await page.goto('/#/rounds');
  await expect(page.getByText('Reading the rounds from BNB testnet.')).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
});

test('times follow the chain when the device clock is wrong', async ({ page }) => {
  await page.clock.install({ time: new Date('2001-01-01T00:00:00Z') });
  await mock(page, chain());
  await page.goto('/#/rounds');
  await expect(round(page, 0)).toContainText(/Joining closes in (2 days 0 hours|1 day 23 hours)\./);
  await expect(round(page, 0)).toContainText('Fresh.');
});

test('an older answer never replaces a newer one, and a later failure keeps the rounds on show', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  const state = chain();
  const down = { now: false };
  await mock(page, state, down);
  await page.goto('/#/rounds');
  await expect(round(page, 0)).toContainText('4 of 20');

  // Notes every count that is ever on the page, however briefly.
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { seen: Set<string> }).seen = seen;
    new MutationObserver(() => {
      for (const [count] of document.body.textContent.matchAll(/\d+ of 20/g)) seen.add(count);
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
  });
  // One refresh is three requests, one after the other.
  let answered = 0;
  page.on('requestfinished', (request) => (answered += request.url().includes('bsc-testnet') ? 1 : 0));
  state.block = 990n;
  state.rounds = [{ ...liveRound, participants: 3 }, demoRound];
  await expect(async () => {
    await page.clock.fastForward(15_000);
    expect(answered).toBeGreaterThanOrEqual(3);
  }).toPass();

  state.block = 1_010n;
  state.rounds = [{ ...liveRound, participants: 5 }, demoRound];
  await expect(async () => {
    await page.clock.fastForward(15_000);
    await expect(round(page, 0)).toContainText('5 of 20', { timeout: 300 });
  }).toPass();

  const seen = await page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen]);
  expect(seen).toContain('5 of 20');
  expect(seen).not.toContain('3 of 20');

  down.now = true;
  await expect(async () => {
    await page.clock.fastForward(15_000);
    await expect(page.getByRole('alert')).toContainText('BNB testnet is not answering', { timeout: 300 });
  }).toPass();
  await expect(round(page, 0)).toContainText('5 of 20');

  // Four days on with no answer, time has passed, but nothing may be claimed that was not read.
  await page.clock.fastForward(100 * HOUR * 1000);
  await expect(round(page, 0)).toContainText('Joining has ended');
  await expect(round(page, 0)).toContainText('The result is being confirmed.');
  await expect(round(page, 0)).toContainText('Fresh.');
  await expect(round(page, 1)).toContainText('Protection has ended');
  await expect(round(page, 1)).not.toContainText('There was no payout');
});

test('says so when there are no rounds, and when none is open', async ({ page }) => {
  const state = chain();
  state.rounds = [];
  await mock(page, state);
  await page.goto('/#/rounds');
  await expect(page.getByText('There are no rounds yet.')).toBeVisible();
  state.rounds = [demoRound];
  await page.reload();
  await expect(page.getByText('No round is open to join right now.')).toBeVisible();
});

test('while cover runs on Chainlink, or on the owner’s demo price, no drop is offered', async ({ page }) => {
  const state = chain();
  state.rounds = [{ ...demoRound, source: SOURCES.chainlink }, demoRound];
  await mock(page, state);
  await page.goto('/#/rounds');
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(page.getByRole('article', { name: /^Round 0:/ })).toContainText('Protection is running');
  await expect(page.getByRole('main')).not.toContainText(/drop the demo price|has one place left/i);
});

test('a stale and a broken price say so, and finished rounds wait behind one line', async ({ page }) => {
  const state = chain();
  state.prices[SOURCES.chainlink] = { price8: 99_920_070n, updatedAt: NOW - 30 * HOUR };
  state.prices[SOURCES.demo] = undefined;
  state.rounds = [
    liveRound,
    demoRound,
    ...Array.from({ length: 5 }, () => ({ ...demoRound, phase: 5, triggered: true })),
  ];
  await mock(page, state);
  await page.goto('/#/rounds');
  await expect(round(page, 0)).toContainText('Out of date. Updated 1 day 6 hours ago. The limit is 1 day 2 hours');
  await expect(round(page, 1)).toContainText('No price');
  // Only a running round is checked, so only there does a bad price block anything.
  await expect(round(page, 0)).not.toContainText('cannot be checked');
  await expect(round(page, 1)).toContainText('cannot be checked');
  await expect(round(page, 1)).toContainText('Not usable.');
  await expect(page.getByRole('article')).toHaveCount(2);
  await page.getByText('5 finished rounds').click();
  await expect(page.getByRole('article')).toHaveCount(7);
  await expect(round(page, 6)).toContainText('Finished with a payout');
  await expect(round(page, 6)).toContainText('If you joined, you can now collect.');
  await expect(round(page, 6).getByText('Demo price', { exact: true })).toBeVisible();
  await expect(round(page, 6).getByText('Wallets joined')).toBeHidden();
  await round(page, 6).getByText('Details of round 6').click();
  await expect(round(page, 6).getByText('Wallets joined')).toBeVisible();
});

test('a round that cannot be read is named, and the others are shown', async ({ page }) => {
  const state = chain();
  state.rounds = [undefined, demoRound];
  await mock(page, state);
  await page.goto('/#/rounds');
  await expect(round(page, 1)).toBeVisible();
  await expect(page.getByText('Round 0 could not be read just now.')).toBeVisible();
  // It might be the one that is open.
  await expect(page.getByText('No round is open to join right now.')).toHaveCount(0);
  await expect(page.getByText('so one of them may be open to join')).toBeVisible();
});

test('once cover is over, the next step is marked and no drop is called too late', async ({ page }) => {
  await showDetails(page);
  const state = chain();
  const over = { ...demoRound, expiry: NOW - 60 };
  state.rounds = [liveRound, demoRound, over, { ...demoRound, phase: 3, triggered: true }];
  await mock(page, state);
  await page.goto('/#/rounds');
  await expect(round(page, 0)).toContainText('is too late to pay out');
  await expect(round(page, 1)).toContainText('is too late to pay out');
  for (const id of [2, 3]) {
    await expect(round(page, id).getByRole('listitem').filter({ hasText: 'Next' })).toContainText('Collect');
    await expect(round(page, id)).not.toContainText('is too late to pay out');
  }
  await expect(round(page, 1).getByText('Next', { exact: true })).toHaveCount(0);
});

test('without a wallet installed, connecting explains what to do', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mock(page, chain());
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  const dialog = page.getByRole('dialog', { name: 'No wallet found in this browser' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Copy this page’s address' }).click();
  await expect(dialog).toContainText('Copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  await expect(dialog.getByRole('link', { name: 'see how it works' })).toHaveAttribute('href', '#/tour');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeFocused();
});

test('a wallet on another network is asked to switch, and stays connected after a reload', async ({ page }) => {
  await addWallet(page);
  await mock(page, chain());
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(page.getByRole('button', { name: /^Your wallet, 0x0000/ })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Your wallet is on a different network');
  await page.getByRole('button', { name: 'Switch to BNB testnet' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: /^Your wallet, 0x0000/ })).toBeVisible();
});

test('on another network, the first step of joining is to switch, and its name says so', async ({ page }) => {
  await addWallet(page);
  await mock(page, chain());
  await page.goto('/#/join/0');
  const main = page.getByRole('main');
  await expect(main.getByText('Step 1 of 4: connect a wallet', { exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(main.getByRole('heading', { name: 'Switch your wallet to BNB testnet' })).toBeVisible();
  await expect(main.getByText('Step 1 of 4: switch the network', { exact: true })).toBeVisible();
  await expect(main.getByText('connect a wallet')).toHaveCount(0);
});

test('a declined connection says so', async ({ page }) => {
  await addWallet(page, { refuses: true });
  await mock(page, chain());
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await page.getByRole('button', { name: 'Test wallet' }).click();
  await expect(page.getByRole('status')).toHaveText('You declined the request in your wallet. Nothing was connected.');
});

test('the keyboard reaches the content first, and an unknown route survives a reload', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/');
  // A key pressed before anything is drawn goes nowhere.
  await expect(page.getByRole('main')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await page.goto('/#/nowhere');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'This page does not exist' })).toBeVisible();
});

test('a main node that hangs does not hold up the first load for long', async ({ page }) => {
  await mock(page, chain());
  await page.route(/bsc-testnet\.bnbchain/, () => undefined);
  await page.goto('/#/rounds');
  await expect(round(page, 0)).toBeVisible({ timeout: 10_000 });
});

test('a link to another page starts it at its top, with the focus and a title of its own', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/#/rounds');
  await expect(page).toHaveTitle('Rounds - QuietCover');
  await round(page, 1).getByRole('link', { name: 'See public record 1' }).click();
  await expect(page.getByRole('heading', { name: 'What the world sees, and what you see' })).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page).toHaveTitle('What the world sees - QuietCover');
  // Choosing another round on the same page moves nothing.
  await page.getByLabel('Round', { exact: true }).focus();
  await page.getByLabel('Round', { exact: true }).selectOption('0');
  await expect(page).toHaveURL(/public\/0$/);
  await expect(page.getByLabel('Round', { exact: true })).toBeFocused();
});

test('an unexpected error leaves a page that explains and offers a way on', async ({ page }) => {
  await mock(page, chain());
  await page.addInitScript(() => {
    Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
      get() {
        throw new Error('broken');
      },
    });
  });
  await page.goto('/#/rounds');
  await expect(page.getByRole('heading', { name: 'Something went wrong on this page' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Nothing you own is affected');
  await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible();
  // A page that formats no number still works.
  await (await openMore(page)).getByRole('link', { name: 'Your positions' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your positions' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the first page says what it is and how it works in three steps, and leads to the demo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page, chain());
  await page.goto('/');
  const main = page.getByRole('main');
  const hero = page.locator('.hero');
  await expect(hero.getByRole('link')).toHaveText(['Try it', 'See how it works']);
  await expect(hero.getByRole('link', { name: 'Try it' })).toHaveAttribute('href', '#/try');
  await expect(hero.getByRole('link', { name: 'See how it works' })).toHaveAttribute('href', '#/tour');
  await expect(hero.getByRole('link', { name: 'See how it works' })).toBeInViewport({ ratio: 1 });
  await expect(main).toContainText('with free test money');
  await expect(main.getByRole('heading', { level: 2 })).toHaveText([
    '1. Buy protection',
    '2. The price falls',
    '3. You get paid',
  ]);
  await expect(main.getByRole('link', { name: 'Try it' })).toHaveCount(2);
  await expect(page.getByRole('article')).toHaveCount(0);
  const height = await page.evaluate(() => document.querySelector('main')!.scrollHeight / innerHeight);
  expect(height).toBeLessThanOrEqual(4);
  // What seals it, who can open it, and why that matters.
  await expect(main).toContainText('On an ordinary public contract, buying protection shows everyone what you fear.');
  await expect(main).toContainText('Here Zama’s encryption seals it, and only you can open it.');
  await expect(main).toContainText('Our other test wallets had put that money up before.');
  // What can still be guessed is one tap away.
  await main.getByRole('link', { name: 'What others can still see' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'What is public, and what is sealed' })).toBeVisible();
  // In sight, and not behind a fold.
  await expect(main.getByText('the six wallets already in it are ours')).toBeVisible();
  await expect(main.getByText('so everyone can tell that it is a guest')).toBeVisible();
  await expect(main.getByText('split between its operators')).toBeVisible();
  await expect(main.getByText('a scrambled code made from your internet address')).toBeVisible();
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Source code and design' })).toHaveAttribute(
    'href',
    'https://github.com/Snatcher27/quietcover',
  );
});

test('the demo leads to the tour while the nodes do not answer, and the tour works without them', async ({ page }) => {
  await mock(page, chain(), { now: true });
  await page.goto('/#/try');
  await expect(page.getByRole('alert')).toContainText('BNB testnet is not answering');
  await expect(page.getByRole('alert').getByRole('button')).toHaveText('Try again');
  await page.getByRole('main').getByRole('link', { name: 'See a real run' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Buying protection shows everyone what you fear' }),
  ).toBeVisible();
});

test('each open round has one thing to do in sight, and the rest behind its details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = chain();
  const over = { ...demoRound, phase: 5, triggered: true };
  state.rounds = [liveRound, over, over, liveRound, over, over, liveRound, liveRound];
  await mock(page, state);
  await page.goto('/#/rounds');
  await expect(round(page, 0)).toBeVisible();
  for (const one of await page.getByRole('article').all()) await expect(one.getByRole('link')).toHaveCount(1);
  await expect(round(page, 0).getByText('Wallets joined')).toBeHidden();
});

const coin = (page: Page) => scene(page).locator('.scene__coin');

test('without WebGL a still drawing stands in, and everything works', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  const problems: string[] = [];
  page.on('pageerror', ({ message }) => problems.push(message));
  await mock(page, chain());
  const loaded = page.waitForResponse(/assets\/scene-/);
  await page.goto('/');
  await loaded;
  await expect(coin(page)).toBeVisible();
  await page.getByRole('link', { name: 'See how it works' }).click();
  await page.getByRole('link', { name: 'Next' }).click();
  await expect(page).toHaveURL(/tour\/2$/);
  await expect(coin(page)).toBeVisible();
  await expect(scene(page).locator('canvas')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('the still drawing gives way to the moving one, and comes back when WebGL is lost', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/');
  await expect(coin(page)).toBeHidden();
  const canvas = scene(page).locator('canvas');
  await canvas.evaluate((one: HTMLCanvasElement) => {
    const lose = one.getContext('webgl2')?.getExtension('WEBGL_lose_context');
    Object.assign(window, { lose });
    lose?.loseContext();
  });
  await expect(coin(page)).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { lose: WEBGL_lose_context }).lose.restoreContext();
  });
  await expect(coin(page)).toBeHidden();
});

test('with reduced motion nothing moves by itself, and the picture still follows the page', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const draws = await countDraws(page);
  await mock(page, chain());
  await page.goto('/');
  await expect(coin(page)).toBeHidden();
  await page.waitForTimeout(500);
  const first = await draws();
  expect(first).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  expect(await draws()).toBe(first);
  await page.evaluate(() => {
    scrollTo(0, innerHeight);
  });
  await expect.poll(draws).toBeGreaterThan(first);
});

test('the picture rests while it is out of sight', async ({ page }) => {
  // The end of the page fills such a screen.
  await page.setViewportSize({ width: 390, height: 600 });
  const draws = await countDraws(page);
  await mock(page, chain());
  await page.goto('/');
  await expect(coin(page)).toBeHidden();
  await page.evaluate(() => {
    scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForTimeout(500);
  const before = await draws();
  await page.waitForTimeout(500);
  expect(await draws()).toBe(before);
});

for (const width of [320, 390, 768, 1280]) {
  test(`at ${String(width)} px nothing shows through the header, however far the page is scrolled`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mock(page, chain());
    for (const path of ['', 'rounds', 'privacy', 'tour/4', 'join/0', 'positions', 'public/1']) {
      await page.goto(`/#/${path}`);
      await page.getByRole('heading').first().waitFor();
      const header = page.locator('.masthead');
      const atTop = await header.screenshot();
      const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      for (let y = 90; y < end; y += 170) {
        await page.evaluate((to) => {
          scrollTo(0, to);
        }, y);
        expect(atTop.equals(await header.screenshot()), `${path} at ${String(y)} px`).toBe(true);
      }
    }
  });
}

/** What is under "More" in the menu. On a phone, the menu itself has to be opened first. */
async function openMore(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  const menu = nav.getByRole('button', { name: 'Menu' });
  if (await menu.isVisible()) await menu.click();
  await nav.getByRole('button', { name: 'More' }).click();
  return nav;
}

test('the old address of the list leads to the page of the rounds, also after a reload', async ({ page }) => {
  await mock(page, chain());
  for (const old of ['/#/#rounds', '/#rounds']) {
    await page.goto('about:blank');
    await page.goto(old);
    await expect(page).toHaveURL(/#\/?rounds$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Rounds' })).toBeVisible();
    await expect(round(page, 0)).toBeVisible();
    await page.reload();
    await expect(round(page, 0)).toBeVisible();
  }
  await expect(page).toHaveTitle('Rounds - QuietCover');
});

for (const width of [360, 390, 1280]) {
  test(`at ${String(width)} px the menu shows three things, and each leads to its page from its top`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await mock(page, chain());
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    const open = async () => {
      if (width < 821) await nav.getByRole('button', { name: 'Menu' }).click();
    };
    await open();
    await expect(nav.getByRole('link')).toHaveText(['Try it', 'How it works']);
    const more = nav.getByRole('button', { name: 'More' });
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(nav.getByRole('link')).toHaveText([
      'Try it',
      'How it works',
      'Rounds',
      'Your positions',
      'Public view',
      'What is private',
    ]);
    for (const one of [...(await nav.getByRole('link').all()), more]) {
      const box = (await one.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    if (width < 821) await nav.getByRole('button', { name: 'Menu' }).click();
    else await more.click();

    for (const [name, path, isMore] of [
      ['Try it', 'try', false],
      ['How it works', 'tour', false],
      ['Rounds', 'rounds', true],
      ['Your positions', 'positions', true],
      ['Public view', 'public', true],
      ['What is private', 'privacy', true],
    ] as const) {
      await page.evaluate(() => {
        scrollTo(0, document.body.scrollHeight);
      });
      if (isMore) await openMore(page);
      else await open();
      await nav.getByRole('link', { name }).click();
      await expect(page).toHaveURL(new RegExp(`#/${path}$`));
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
      await expect(page.getByRole('main')).toBeFocused();
      await expect(nav.getByRole('link', { name: 'Rounds' })).toHaveCount(0);
    }
    await page.goto('/#/join/0');
    await page.getByRole('link', { name: 'All rounds' }).click();
    await expect(page).toHaveURL(/#\/rounds$/);
    await page.goto('/#/join/99');
    await page.getByRole('link', { name: 'Find an open round' }).click();
    await expect(round(page, 0)).toBeVisible();
    await page.getByRole('link', { name: 'QuietCover', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Your dollar slips.' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  });
}

test('on a wide screen, More opens and closes with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mock(page, chain());
  await page.goto('/#/tour');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const more = nav.getByRole('button', { name: 'More' });
  const first = nav.getByRole('link', { name: 'Rounds' });
  await nav.getByRole('link', { name: 'How it works' }).focus();
  await page.keyboard.press('Tab');
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(first).toBeHidden();
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(first).toBeVisible();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  await expect(first).toBeHidden();
  await more.click();
  await page.mouse.click(200, 600);
  await expect(first).toBeHidden();
});

test('on a phone the menu closes when it is left, and the keyboard goes in the order of the screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page, chain());
  await page.goto('/#/positions');
  const menu = page.getByRole('button', { name: 'Menu' });
  const first = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Try it' });
  await menu.click();
  await expect(first).toBeVisible();
  await page.mouse.click(60, 500);
  await expect(first).toBeHidden();

  await page.getByRole('link', { name: 'QuietCover', exact: true }).focus();
  const header = page.locator('.masthead');
  await page.keyboard.press('Tab');
  await expect(header.getByRole('button', { name: 'Connect wallet' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toBeFocused();
  await page.keyboard.press('Enter');
  for (const name of ['Try it', 'How it works']) {
    await page.keyboard.press('Tab');
    await expect(header.getByRole('link', { name })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(header.getByRole('button', { name: 'More' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(first).toBeHidden();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');

  await menu.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(first).toBeHidden();
  await expect(menu).toBeFocused();
});

test('on a phone no screen of the tour begins with something cut in half', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page, chain());
  for (let screen = 1; screen <= 5; screen++) {
    await page.goto(`/#/tour/${String(screen)}`);
    await expect(page.getByText(`${String(screen)} of 5`)).toContainText('Test money and a demo price');
    await expectWholeThings(page);
  }
  await page.goto('/#/try');
  await expect(page.getByText('Free demo, about 3 minutes')).toBeVisible();
  await expectWholeThings(page);
});

test('a phone held sideways has the first headline clear of the header', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await mock(page, chain());
  await page.goto('/');
  const box = await page.getByRole('heading', { level: 1 }).boundingBox();
  const header = await page.locator('.masthead').boundingBox();
  // The fade below the header is 18 px high.
  expect(box!.y).toBeGreaterThan(header!.y + header!.height + 18);
  await expect(page.locator('.hero').getByRole('link', { name: 'Try it' })).toBeInViewport({ ratio: 1 });
});

test('a screen reader gets the final numbers of the opening, and not each one on the way', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/');
  await expect(page.locator('.opening')).toMatchAriaSnapshot(`
    - paragraph: $0.90 Demo price
    - heading "2. The price falls" [level=2]
    - paragraph
    - paragraph: "500"
  `);
});

test('without the chain’s answer the public view shows our own record, and says that it is a copy', async ({
  page,
}) => {
  await page.route(/bsc-testnet/, (route) => route.abort());
  await page.goto('/#/public/2');
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  const record = page.getByRole('region', { name: 'Until then, a record of our own' });
  await expect(record).toContainText('Our copy: BNB testnet has not answered');
  await expect(record.locator('.reference')).toHaveCount(4);
  await expect(record).toContainText('We own this wallet');
});

test('positions lead someone without a wallet to the demo, the tour and the rounds', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/#/positions');
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: 'See how it works' })).toHaveAttribute('href', '#/tour');
  await expect(main.getByRole('link', { name: 'See the rounds' })).toHaveAttribute('href', '#/rounds');
  await main.getByRole('link', { name: 'Try the demo' }).click();
  await expect(page).toHaveURL(/#\/try$/);
});
