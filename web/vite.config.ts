import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const page = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// `--mode check` builds one extra page, used only by the live encryption check, into its own folder.
export default defineConfig(({ mode }) => ({
  // Relative, so that the site works under any path of a static host.
  base: './',
  plugins: [react()],
  server: { fs: { allow: ['..'] } },
  // Pre-bundling would move the SDK away from the worker file that it loads by relative path.
  optimizeDeps: { exclude: ['@zama-fhe/sdk', '@zama-fhe/react-sdk'] },
  worker: { format: 'es' },
  build:
    mode === 'check'
      ? { outDir: 'build/check', rolldownOptions: { input: page('./tests/encrypt/index.html') } }
      : { outDir: 'dist' },
  test: { include: ['src/**/*.test.ts'] },
}));
