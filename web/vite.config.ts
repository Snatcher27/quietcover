import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const page = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Two extra builds are only for tests, each in its own folder. `--mode check` is one page, for the live
// encryption check. `--mode join` is the site itself, on a chain that runs on this computer.
export default defineConfig(({ mode }) => ({
  // Relative, so that the site works under any path of a static host.
  base: './',
  plugins: [react()],
  server: { fs: { allow: ['..'] } },
  // Pre-bundling would move the SDK away from the worker file that it loads by relative path.
  optimizeDeps: { exclude: ['@zama-fhe/sdk', '@zama-fhe/react-sdk'] },
  worker: { format: 'es' },
  resolve: {
    alias:
      mode === 'join'
        ? [
            { find: /^\.\/network$/, replacement: page('./tests/local/network.ts') },
            { find: /^\.\/zamaNetwork$/, replacement: page('./tests/local/zamaNetwork.ts') },
          ]
        : [],
  },
  build:
    mode === 'check'
      ? { outDir: 'build/check', rolldownOptions: { input: page('./tests/encrypt/index.html') } }
      : { outDir: mode === 'join' ? 'build/join' : 'dist' },
  test: { include: ['src/**/*.test.ts', 'worker/**/*.test.ts'] },
}));
