// Joining, following and collecting, on a chain that runs on this computer. Run `npx hardhat build` in the folder above first.
import { defineConfig } from '@playwright/test';

import base from './playwright.config.ts';

export default defineConfig({
  ...base,
  testMatch: ['join.spec.ts', 'positions.spec.ts', 'drop.spec.ts', 'demo.spec.ts', 'guest.spec.ts'],
  globalSetup: './tests/local/chain.ts',
  // They share the chain and its clock.
  workers: 1,
  timeout: 45_000,
  // A machine without a graphics chip draws the picture slowly. Still shorter than the 15 seconds after which a page looks
  // again by itself, so that a step that only shows then is found.
  expect: { timeout: 10_000 },
  use: { ...base.use, baseURL: 'http://127.0.0.1:4175' },
  webServer: [
    {
      command: 'npx hardhat node --network hardhatMainnet --hostname 127.0.0.1 --port 8546',
      cwd: '..',
      port: 8546,
    },
    {
      command: 'npx vite preview --bypass-lock --mode join --host 127.0.0.1 --port 4175 --strictPort',
      url: 'http://127.0.0.1:4175',
    },
  ],
});
