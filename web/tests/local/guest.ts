// Takes the place of the endpoint that pays a guest wallet's fees, which only runs in Cloudflare's Worker. Its codes are
// those of worker/rules.ts, and worker/worker.test.ts tests the real one.
import type { Page } from '@playwright/test';
import { parseEther, type Address } from 'viem';

import type { Code } from '../../worker/rules.ts';
import { chain } from './chain.ts';

export async function payGuests(page: Page) {
  const endpoint = {
    /** What GET and POST answer. `silent`: nothing. */
    status: 'ready' as Code | 'silent',
    code: 'sent' as Code | 'silent',
    /** What arrives, whatever the answer is. Gas costs more on this chain than on the real one. */
    pays: parseEther('1'),
    /** Every address that money was asked for. */
    asked: [] as Address[],
  };
  await page.route('**/api/guest', async (route) => {
    const request = route.request();
    const isPost = request.method() === 'POST';
    if (isPost) {
      const { address } = request.postDataJSON() as { address: Address };
      endpoint.asked.push(address);
      if (endpoint.pays > 0n && (await chain.getBalance({ address })) === 0n)
        await chain.setBalance({ address, value: endpoint.pays });
    }
    const code = isPost ? endpoint.code : endpoint.status;
    if (code === 'silent') return route.abort();
    return route.fulfill({ json: { code, ...(isPost ? {} : { ready: code === 'ready', address: null }) } });
  });
  return endpoint;
}
