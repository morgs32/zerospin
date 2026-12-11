import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { defineBrowserProvider } from '@vitest/browser';
import { defineConfig } from 'vitest/config';

import { openStoryBrowser } from './.storybook/openStoryBrowser';
import {
  cliVitestPort,
  storybookUrl,
  storybookVitestPort,
  storyTestCookie,
} from './.storybook/storyTestOrigin';

const vitestPort =
  process.env.VITEST_STORYBOOK === 'true' ? storybookVitestPort : cliVitestPort;
export default defineConfig({
  plugins: [
    storybookTest({
      configDir: '.storybook',
      storybookUrl: storybookUrl.origin,
      tags: { include: ['standalone-test'] },
    }),
  ],
  test: {
    api: { host: '127.0.0.1', port: vitestPort, strictPort: true },
    browser: {
      enabled: true,
      headless: true,
      provider: defineBrowserProvider({
        name: 'bun-webview',
        supportedBrowser: ['chromium'],
        providerFactory: project =>
          openStoryBrowser(project, storybookUrl, {
            ...storyTestCookie,
            value: String(vitestPort),
          }),
      }),
      instances: [{ browser: 'chromium' }],
    },
    setupFiles: ['./.storybook/vitest.setup.ts'],
  },
});
