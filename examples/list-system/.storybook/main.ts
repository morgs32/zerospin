import type { StorybookConfig } from '@storybook/react-vite';
import { mergeConfig } from 'vite';

import { previewBuild } from '../../../packages/storybook/previewBuild.ts';

import { storybookUrl } from './storyTestOrigin.ts';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  addons: [
    '@storybook/addon-vitest',
    {
      name: '@zerospin/storybook',
      options: { configFile: '../zerospin.config.ts' },
    },
  ],
  viteFinal(config) {
    return mergeConfig(config, {
      ...previewBuild,
      optimizeDeps: {
        // Vite discovers the SharedWorker's imports only after the story opens its session.
        include: [
          '@zerospin/browser > drizzle-orm/sqlite-core/table',
          '@zerospin/browser > drizzle-orm/sqlite-proxy',
          '@zerospin/browser > wa-sqlite',
          '@zerospin/browser > wa-sqlite/dist/wa-sqlite-async.mjs',
          '@zerospin/browser > wa-sqlite/src/examples/IDBBatchAtomicVFS.js',
          'effect/Clock',
        ],
      },
      server: {
        allowedHosts: [storybookUrl.hostname],
        ...(process.env.PORTLESS_URL && {
          hmr: {
            clientPort: 443,
            // Storybook also loads viteFinal when it starts the Vitest test panel.
            path: config.server?.middlewareMode
              ? '/__storybook_hmr'
              : '/__vitest_hmr',
          },
        }),
      },
    });
  },
};

// oxlint-disable-next-line import/no-default-export -- Storybook loads the default configuration export.
export default config;
