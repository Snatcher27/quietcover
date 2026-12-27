// Checks against the real network. Slower, and they need Zama's testnet and BNB testnet to be up.
import { defineConfig } from '@playwright/test';

import base from './playwright.config.ts';

export default defineConfig({
  ...base,
  testMatch: 'live.spec.ts',
  timeout: 120_000,
  webServer: [
    base.webServer ?? [],
    {
      command: 'npx vite preview --bypass-lock --mode check --host 127.0.0.1 --port 4174 --strictPort',
      url: 'http://127.0.0.1:4174/tests/encrypt/index.html',
    },
  ].flat(),
});
