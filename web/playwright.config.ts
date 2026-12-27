import { defineConfig } from '@playwright/test';

const proxy = process.env.HTTPS_PROXY;

export default defineConfig({
  testDir: './tests',
  testMatch: 'rounds.spec.ts',
  outputDir: 'build/test-results',
  forbidOnly: true,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    timezoneId: 'UTC',
    launchOptions: {
      executablePath: process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium',
      ...(proxy && { proxy: { server: proxy, bypass: '127.0.0.1,localhost' } }),
    },
  },
  webServer: {
    // The live check serves two builds side by side, which Vite refuses unless told that it is meant.
    command: 'npx vite preview --bypass-lock --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
  },
});
