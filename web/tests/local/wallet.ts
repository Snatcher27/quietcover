// A wallet extension for the join tests. It announces itself like a real one and passes requests on to
// the local chain, whose accounts are unlocked. The test decides whether it agrees.
import type { Page } from '@playwright/test';
import type { Address } from 'viem';

import { CHAIN, RPC_URLS } from './network.ts';

interface TestWallet {
  /** Methods the owner says no to. */
  refuses: string[];
  /** Transactions are sent, but answered with an error. */
  breaks: boolean;
  /** Every transaction and signature asked for. */
  asked: string[];
  switchTo: (account: string) => void;
}

export async function addWallet(page: Page, account: Address, { connected = true } = {}) {
  await page.addInitScript(
    ({ first, connected, url, chainId }) => {
      const ACCOUNT = 'test-wallet-account';
      const account = () => localStorage.getItem(ACCOUNT) ?? first;
      const listeners: Record<string, ((value: unknown) => void)[]> = {};
      const wallet: TestWallet = {
        refuses: [],
        breaks: false,
        asked: [],
        switchTo: (next) => {
          localStorage.setItem(ACCOUNT, next);
          listeners.accountsChanged?.forEach((listener) => {
            listener([next]);
          });
        },
      };
      if (connected && !localStorage.getItem(ACCOUNT)) {
        localStorage.setItem(ACCOUNT, first);
        localStorage.setItem('wagmi.recentConnectorId', '"test.wallet"');
        localStorage.setItem('wagmi.test.wallet.connected', 'true');
      }
      const provider = {
        on: (name: string, listener: (value: unknown) => void) => (listeners[name] ??= []).push(listener),
        removeListener: (name: string, listener: (value: unknown) => void) => {
          listeners[name] = (listeners[name] ?? []).filter((one) => one !== listener);
        },
        request: async ({ method, params }: { method: string; params?: unknown[] }) => {
          if (method === 'eth_sendTransaction' || method.startsWith('eth_signTypedData')) {
            wallet.asked.push(method);
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
          if (wallet.refuses.includes(method)) throw Object.assign(new Error('User rejected'), { code: 4001 });
          if (method === 'eth_requestAccounts') localStorage.setItem(ACCOUNT, account());
          if (method === 'eth_accounts' || method === 'eth_requestAccounts')
            return localStorage.getItem(ACCOUNT) ? [account()] : [];
          if (method === 'wallet_requestPermissions') {
            localStorage.setItem(ACCOUNT, account());
            const caveats = [{ type: 'restrictReturnedAccounts', value: [account()] }];
            return [{ parentCapability: 'eth_accounts', caveats }];
          }
          if (method === 'eth_chainId') return `0x${chainId.toString(16)}`;
          const answer = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params ?? [] }),
          });
          const { result, error } = (await answer.json()) as {
            result: unknown;
            error?: { code: number; message: string };
          };
          if (error) throw Object.assign(new Error(error.message), { code: error.code });
          if (wallet.breaks && method === 'eth_sendTransaction') {
            throw Object.assign(new Error('Internal error'), { code: -32603 });
          }
          return result;
        },
      };
      Object.assign(window, { testWallet: wallet });
      const info = { uuid: 'test', name: 'Test wallet', rdns: 'test.wallet', icon: 'data:image/svg+xml,<svg/>' };
      const detail = Object.freeze({ info, provider });
      const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
      window.addEventListener('eip6963:requestProvider', announce);
      announce();
    },
    { first: account, connected, url: RPC_URLS[0], chainId: CHAIN.id },
  );
  return {
    refuse: (...methods: string[]) =>
      page.evaluate((all) => {
        (window as unknown as { testWallet: TestWallet }).testWallet.refuses = all;
      }, methods),
    breakDown: () =>
      page.evaluate(() => {
        (window as unknown as { testWallet: TestWallet }).testWallet.breaks = true;
      }),
    asked: () => page.evaluate(() => (window as unknown as { testWallet: TestWallet }).testWallet.asked),
    switchTo: (next: Address) =>
      page.evaluate((one) => {
        (window as unknown as { testWallet: TestWallet }).testWallet.switchTo(one);
      }, next),
  };
}
