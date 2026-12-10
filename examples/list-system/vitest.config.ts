import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import {
  playwright,
  PlaywrightBrowserProvider,
} from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

import {
  cliVitestPort,
  storybookUrl,
  storybookVitestPort,
  storyTestCookie,
} from './.storybook/storyTestOrigin';

const vitestPort =
  process.env.VITEST_STORYBOOK === 'true' ? storybookVitestPort : cliVitestPort;
const cookie = { ...storyTestCookie, value: String(vitestPort) };

class StorybookChromium extends PlaywrightBrowserProvider {
  override openPage(
    sessionId: string,
    localUrl: string,
    options: { parallel: boolean },
  ) {
    const { pathname, search } = new URL(localUrl);
    return super.openPage(
      sessionId,
      new URL(pathname + search, storybookUrl).href,
      options,
    );
  }
}

export default defineConfig({
  plugins: [
    storybookTest({
      configDir: '.storybook',
      storybookUrl: storybookUrl.origin,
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
    api: { host: '127.0.0.1', port: vitestPort, strictPort: true },
    browser: {
      enabled: true,
      headless: true,
      provider: {
        ...playwright(),
        providerFactory: project =>
          new StorybookChromium(project, {
            contextOptions: {
              storageState: { cookies: [cookie], origins: [] },
            },
          }),
      },
      instances: [{ browser: 'chromium' }],
    },
    setupFiles: ['./.storybook/vitest.setup.ts'],
  },
});
