import { expect, test } from '@playwright/test';

test('the rounds load from BNB testnet', async ({ page }) => {
  await page.goto('http://127.0.0.1:4173/');
  const live = page.getByRole('article', { name: /^Round 3 / });
  await expect(live).toBeVisible({ timeout: 40_000 });
  await expect(live.getByRole('link', { name: 'Chainlink' })).toBeVisible();
});

test("Zama's SDK encrypts a side and an amount in the browser", async ({ page }) => {
  await page.goto('http://127.0.0.1:4174/tests/encrypt/index.html');
  await page.getByText('Ready').waitFor();
  const result = await page.evaluate(() =>
    (
      window as unknown as {
        encryptJoin(): Promise<{ encryptedValues: string[]; inputProof: string; seconds: number; isolated: boolean }>;
      }
    ).encryptJoin(),
  );
  console.log(`Encrypted in ${result.seconds.toFixed(1)} s, with threads: ${String(result.isolated)}`);
  expect(result.encryptedValues).toHaveLength(2);
  for (const handle of result.encryptedValues) expect(handle).toMatch(/^0x[0-9a-f]{64}$/);
  expect(result.inputProof).toMatch(/^0x[0-9a-f]{200,}$/);
});

test('a permit is signed in the browser, and nobody can open a balance that is not theirs', async ({ page }) => {
  await page.goto('http://127.0.0.1:4174/tests/encrypt/index.html');
  await page.getByText('Ready').waitFor();
  const { signed, opened, refusal } = await page.evaluate(() =>
    (
      window as unknown as { openAnothers(): Promise<{ signed: boolean; opened: string[]; refusal: string[] }> }
    ).openAnothers(),
  );
  console.log(refusal.join('\n'));
  expect(signed).toBe(true);
  expect(opened).toEqual([]);
  expect(refusal.join(' ')).toMatch(/not (authorized|allowed|entitled)/i);
});

test('a lone visitor is offered a demo round with one place left, or told that none is ready', async ({ page }) => {
  await page.goto('http://127.0.0.1:4173/');
  const box = page.getByRole('region', { name: 'Try the whole thing in a few minutes' });
  await expect(box).toContainText(/has one place left, for you|No round is ready for one person right now/, {
    timeout: 40_000,
  });
  // The finished rounds of the rehearsal, whatever else is open.
  await expect(page.getByRole('article', { name: /^Round 1 / })).toContainText('Finished with a payout');
  await expect(page.getByRole('article', { name: /^Round 2 / })).toContainText('Finished without a payout');
});

test('the public view shows round 1 as BNB testnet stores it, and what the owner of our wallet sees', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:4173/#/public');
  const rows = page.locator('.everyone__table tbody tr');
  await expect(rows).toHaveCount(7, { timeout: 40_000 });
  for (const row of await rows.all()) {
    await expect(row.getByRole('link')).toHaveAttribute('href', /testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
  }
  const letter = page.getByRole('table').first();
  await expect(letter).toContainText('We own this wallet: here is what its owner sees');
  await expect(letter).toContainText('500 test USDC');
  // Real references: 32 bytes each, all different.
  const shown = (await page.locator('.reference code').allTextContents()).map((text) => text.replaceAll(/\s/g, ''));
  expect(shown).toHaveLength(4);
  for (const reference of shown) expect(reference).toMatch(/^(?!0{64})[0-9a-f]{64}$/);
  expect(new Set(shown).size).toBe(4);
  // Any other wallet stays sealed.
  await page.getByLabel('Wallet', { exact: true }).selectOption({ index: 1 });
  await expect(letter.getByText('Sealed', { exact: true })).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('without the node that lists past events, round 2 is shown in full, and its times are said to be a copy', async ({
  page,
}) => {
  await page.route(/publicnode/, (route) => route.abort());
  await page.goto('http://127.0.0.1:4173/#/public/2');
  await expect(page.locator('.everyone__table tbody tr')).toHaveCount(7, { timeout: 40_000 });
  await expect(page.locator('.reference')).toHaveCount(4);
  await expect(
    page.getByText('Read from BNB testnet just now; join time from the site’s copy', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
});
