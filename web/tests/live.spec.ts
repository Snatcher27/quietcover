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
