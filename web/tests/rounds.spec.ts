import { expect, test, type Page } from '@playwright/test';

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

const round = (page: Page, id: number) => page.getByRole('article', { name: new RegExp(`^Round ${String(id)} `) });

for (const width of [1280, 390]) {
  test(`at ${String(width)} px the list loads without a wallet and never scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await mock(page, chain());
    await page.goto('/');

    const live = round(page, 0);
    await expect(live).toContainText('Pays out if USDT stays at or below $0.97 for 10 minutes');
    await expect(live).toContainText('Open to join');
    await expect(live).toContainText('2% of your cover');
    await expect(live).toContainText('4 of 20');
    await expect(live).toContainText('$0.9992007');
    await expect(live).toContainText('Fresh. Updated 2 hours 0 minutes ago');
    await expect(live).toContainText('This round relies on one source, Chainlink.');
    await expect(live).not.toContainText('Demo price');
    await expect(live.getByRole('link', { name: 'Join round 0' })).toHaveAttribute('href', '#/join/0');

    await expect(live).toContainText('A drop that starts after 19 Jan 2027, 07:50 UTC is too late to pay out.');

    const demo = round(page, 1);
    await expect(demo).toContainText('Cover is running');
    await expect(demo.getByRole('link', { name: /^Join/ })).toHaveCount(0);
    await expect(demo.locator('.price')).toHaveText('$0.95Demo price');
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
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('The rounds could not be loaded', { timeout: 20_000 });
});

test('retrying after a failed first load keeps the message and the focus until there is an answer', async ({
  page,
}) => {
  const down = { now: true };
  await mock(page, chain(), down);
  await page.goto('/');
  const button = page.getByRole('alert').getByRole('button');
  await expect(button).toHaveText('Try again');
  await page.unrouteAll();
  await page.route(/bsc-testnet/, () => undefined);
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('Trying again');
  await expect(button).toBeFocused();
});

test('a failed RPC shows a retry message, and trying again loads the rounds', async ({ page }) => {
  const down = { now: true };
  await mock(page, chain(), down);
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('The rounds could not be loaded');
  await expect(page.getByRole('article')).toHaveCount(0);
  down.now = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(round(page, 0)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('while the first answer is awaited, no numbers are shown', async ({ page }) => {
  await page.route(/bsc-testnet/, () => undefined);
  await page.goto('/');
  await expect(page.getByText('Reading the rounds from BNB testnet.')).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(0);
});

test('times follow the chain when the device clock is wrong', async ({ page }) => {
  await page.clock.install({ time: new Date('2001-01-01T00:00:00Z') });
  await mock(page, chain());
  await page.goto('/');
  await expect(round(page, 0)).toContainText(/Joining closes in (2 days 0 hours|1 day 23 hours)\./);
  await expect(round(page, 0)).toContainText('Fresh.');
});

test('an older answer never replaces a newer one, and a later failure keeps the rounds on show', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  const state = chain();
  const down = { now: false };
  await mock(page, state, down);
  await page.goto('/');
  await expect(round(page, 0)).toContainText('4 of 20');

  // Notes every count that is ever on the page, however briefly.
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { seen: Set<string> }).seen = seen;
    new MutationObserver(() => {
      for (const [count] of document.body.innerText.matchAll(/\d+ of 20/g)) seen.add(count);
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
  await expect(round(page, 1)).toContainText('Cover has ended');
  await expect(round(page, 1)).not.toContainText('There was no payout');
});

test('says so when there are no rounds, and when none is open', async ({ page }) => {
  const state = chain();
  state.rounds = [];
  await mock(page, state);
  await page.goto('/');
  await expect(page.getByText('There are no rounds yet.')).toBeVisible();
  state.rounds = [demoRound];
  await page.reload();
  await expect(page.getByText('No round is open to join right now.')).toBeVisible();
});

test('while cover runs on Chainlink, or on the owner’s demo price, no drop is offered', async ({ page }) => {
  const state = chain();
  state.rounds = [{ ...demoRound, source: SOURCES.chainlink }, demoRound];
  await mock(page, state);
  await page.goto('/');
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(page.getByRole('article', { name: /^Round 0 / })).toContainText('Cover is running');
  await expect(page.getByRole('main')).not.toContainText(/drop the demo price|has one place left/i);
});

test('a stale and a broken price say so, and older finished rounds wait behind a button', async ({ page }) => {
  const state = chain();
  state.prices[SOURCES.chainlink] = { price8: 99_920_070n, updatedAt: NOW - 30 * HOUR };
  state.prices[SOURCES.demo] = undefined;
  state.rounds = [
    liveRound,
    demoRound,
    ...Array.from({ length: 5 }, () => ({ ...demoRound, phase: 5, triggered: true })),
  ];
  await mock(page, state);
  await page.goto('/');
  await expect(round(page, 0)).toContainText('Out of date. Updated 1 day 6 hours ago. The limit is 1 day 2 hours');
  await expect(round(page, 1)).toContainText('No price');
  // Only a running round is checked, so only there does a bad price block anything.
  await expect(round(page, 0)).not.toContainText('cannot be checked');
  await expect(round(page, 1)).toContainText('cannot be checked');
  await expect(round(page, 1)).toContainText('Not usable.');
  await expect(page.getByRole('article')).toHaveCount(5);
  await expect(round(page, 6)).toContainText('Finished with a payout');
  await expect(round(page, 6)).toContainText('If you joined, you can now collect.');
  await expect(round(page, 6).getByText('Demo price', { exact: true })).toBeVisible();
  await expect(round(page, 6).getByText('Wallets joined')).toBeHidden();
  await round(page, 6).getByText('Details of round 6').click();
  await expect(round(page, 6).getByText('Wallets joined')).toBeVisible();
  await page.getByRole('button', { name: 'Show 2 older rounds' }).click();
  await expect(page.getByRole('article')).toHaveCount(7);
});

test('a round that cannot be read is named, and the others are shown', async ({ page }) => {
  const state = chain();
  state.rounds = [undefined, demoRound];
  await mock(page, state);
  await page.goto('/');
  await expect(round(page, 1)).toBeVisible();
  await expect(page.getByText('Round 0 could not be read just now.')).toBeVisible();
  // It might be the one that is open.
  await expect(page.getByText('No round is open to join right now.')).toHaveCount(0);
  await expect(page.getByText('so one of them may be open to join')).toBeVisible();
});

test('once cover is over, the next step is marked and no drop is called too late', async ({ page }) => {
  const state = chain();
  const over = { ...demoRound, expiry: NOW - 60 };
  state.rounds = [liveRound, demoRound, over, { ...demoRound, phase: 3, triggered: true }];
  await mock(page, state);
  await page.goto('/');
  await expect(round(page, 0)).toContainText('is too late to pay out');
  await expect(round(page, 1)).toContainText('is too late to pay out');
  for (const id of [2, 3]) {
    await expect(round(page, id).getByRole('listitem').filter({ hasText: 'Next' })).toContainText('Collect');
    await expect(round(page, id)).not.toContainText('is too late to pay out');
  }
  await expect(round(page, 1).getByText('Next', { exact: true })).toHaveCount(0);
});

test('without a wallet installed, connecting explains what to do', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await expect(page.getByRole('dialog', { name: 'No wallet found in this browser' })).toBeVisible();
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
  await page.goto('/');
  await expect(round(page, 0)).toBeVisible({ timeout: 10_000 });
});

test('a link to another page starts it at its top, with the focus and a title of its own', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/');
  await expect(page).toHaveTitle(/^QuietCover: private cover against/);
  await round(page, 1).getByRole('link', { name: 'See what the world sees of round 1' }).click();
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

test('without a round for a lone visitor, the box says so and leads to a finished one', async ({ page }) => {
  const state = chain();
  state.rounds = [liveRound, { ...demoRound, phase: 5, triggered: true }];
  await mock(page, state);
  await page.goto('/');
  const box = page.getByRole('region', { name: 'Try the whole thing in a few minutes' });
  await expect(box).toContainText('No round is ready for one person right now.');
  await expect(box.getByRole('link', { name: 'See finished round 1' })).toHaveAttribute('href', '#/public/1');
  await expect(box).not.toContainText(/soon|minutes? from now|hours?/);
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
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Something went wrong on this page' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Nothing you own is affected');
  await expect(page.getByRole('link', { name: 'Your positions' })).toBeVisible();
  await page.getByRole('link', { name: 'Public view' }).click();
  await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible();
});

test('the explanation comes right after the first lines, before the rounds', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/');
  await expect(round(page, 0)).toBeVisible();
  const headings = await page.getByRole('heading', { level: 2 }).allTextContents();
  expect(headings.slice(0, 3)).toEqual(['How a round works', 'Try the whole thing in a few minutes', 'Joining now']);
});

test('the first thing on offer leads to the box for lone visitors', async ({ page }) => {
  await mock(page, chain());
  await page.goto('/');
  await expect(round(page, 0)).toBeVisible();
  await page.getByRole('button', { name: 'Try it in a few minutes' }).click();
  const title = page.getByRole('heading', { name: 'Try the whole thing in a few minutes' });
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
});

test('of several rounds of one kind that are open, only the first is shown in full', async ({ page }) => {
  const state = chain();
  state.rounds = [liveRound, liveRound];
  await mock(page, state);
  await page.goto('/');
  await expect(round(page, 1).getByText('This round relies on one source')).toBeVisible();
  await expect(round(page, 0)).toContainText('Joining closes in');
  await expect(round(page, 0).getByRole('link', { name: 'Join round 0' })).toBeVisible();
  await expect(round(page, 0).getByText('Premium', { exact: true })).toBeHidden();
});
