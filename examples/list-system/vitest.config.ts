import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    storybookTest({
      configDir: '.storybook',
      storybookUrl: 'https://list-system.zerospin.localhost',
      tags: { include: ['standalone-test'] },
    }),
  ],
  optimizeDeps: {
    // Vite discovers the SharedWorker's imports only after the story opens its session.
    include: [
      '@zerospin/browser > drizzle-orm/sqlite-proxy',
      '@zerospin/browser > wa-sqlite',
      '@zerospin/browser > wa-sqlite/dist/wa-sqlite-async.mjs',
      '@zerospin/browser > wa-sqlite/src/examples/IDBBatchAtomicVFS.js',
      'effect/Clock',
    ],
  },
  test: {
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
    setupFiles: ['./.storybook/vitest.setup.ts'],
  },
});
