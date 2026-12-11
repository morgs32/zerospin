import type { StorybookConfig } from '@storybook/react-vite';
import { mergeConfig } from 'vite';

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
