import { expect, test } from '@playwright/test';

test('the rounds load from BNB testnet', async ({ page }) => {
  await page.goto('http://127.0.0.1:4173/');
  const live = page.getByRole('article', { name: /^Round 0 / });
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

test('the public view shows the seven wallets of round 2 as BNB testnet stores them', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:4173/#/public/2');
  const rows = page.locator('.everyone__table tbody tr');
  await expect(rows).toHaveCount(7, { timeout: 40_000 });
  for (const row of await rows.all()) {
    await expect(row.getByRole('link')).toHaveAttribute('href', /testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
  }
  // Real references: 32 bytes each, all different.
  const shown = (await page.locator('.reference code').allTextContents()).map((text) => text.replaceAll(/\s/g, ''));
  expect(shown).toHaveLength(4);
  for (const reference of shown) expect(reference).toMatch(/^(?!0{64})[0-9a-f]{64}$/);
  expect(new Set(shown).size).toBe(4);
  await expect(page.getByRole('table').first().getByText('Sealed', { exact: true })).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('without the node that lists past events, round 3 is shown from the site’s own list, and says so', async ({
  page,
}) => {
  await page.route(/publicnode/, (route) => route.abort());
  await page.goto('http://127.0.0.1:4173/#/public/3');
  await expect(page.locator('.everyone__table tbody tr')).toHaveCount(7, { timeout: 40_000 });
  await expect(page.getByText('comes from a copy kept on this site')).toBeVisible();
  await expect(page.locator('.reference')).toHaveCount(4);
  await expect(
    page.getByText('Read from BNB testnet just now; join time from the site’s copy', { exact: true }),
  ).toBeVisible();
});
