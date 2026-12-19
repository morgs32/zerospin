import { fileURLToPath } from 'node:url';

import type { StorybookConfig } from '@storybook/react-vite';
import { mergeConfig } from 'vite';

import { previewBuild } from '../../storybook/previewBuild.js';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  viteFinal(config) {
    return mergeConfig(config, {
      ...previewBuild,
      resolve: {
        alias: [
          {
            find: /^@zerospin\/devtools\/(.+)$/,
            replacement:
              fileURLToPath(new URL('../../devtools/src/', import.meta.url)) +
              '$1',
          },
        ],
      },
      server: {
        allowedHosts: ['devtools.zerospin.localhost'],
        ws: { clientPort: 443 },
      },
    });
  },
};

export default config;
