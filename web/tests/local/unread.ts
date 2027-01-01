// Nodes that fail to answer one kind of read, for tests of trying again.
import { expect, type Page } from '@playwright/test';

import { RPC_URLS } from './network.ts';

/** How the reads are told apart: that of the wallet starts with its tBNB, getEthBalance. Both ask for getPosition. */
export const isWalletRead = (body: string) => body.includes('4d2301cc');
export const isPositionsRead = (body: string) => body.includes('d29f541d') && !isWalletRead(body);

/** Makes the reads that `isMeant` picks fail, until `hang` leaves them without an answer and `answer` lets them through. */
export async function breakReads(page: Page, isMeant: (body: string) => boolean) {
  let mode: 'fail' | 'hang' | 'answer' = 'fail';
  let release: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(RPC_URLS[0], async (route) => {
    if (mode === 'answer' || !isMeant(route.request().postData() ?? '')) return route.continue();
    if (mode === 'fail') return route.abort();
    await released;
    await route.continue().catch(() => undefined);
  });
  return {
    hang: () => {
      mode = 'hang';
    },
    answer: () => {
      mode = 'answer';
      release();
    },
  };
}

/**
 * Presses "Try again" in the message with this title, by keyboard, and expects that it keeps its place and the focus
 * while there is no answer yet. Then lets the answer come, and expects the message to go.
 */
export async function expectKeptWhileRetrying(
  page: Page,
  title: string,
  reads: Awaited<ReturnType<typeof breakReads>>,
) {
  const main = page.getByRole('main');
  const notice = main.getByRole('alert').filter({ hasText: title });
  const button = notice.getByRole('button');
  await expect(button).toHaveText('Try again');
  reads.hang();
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveText('Trying again');
  await expect(button).toBeFocused();
  await expect(main.getByText(/^Reading your/)).toHaveCount(0);
  reads.answer();
  await expect(notice).toHaveCount(0);
}
