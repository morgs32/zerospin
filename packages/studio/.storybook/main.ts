import { fileURLToPath } from 'node:url';

import type { StorybookConfig } from '@storybook/react-vite';
import { mergeConfig } from 'vite';

import { previewBuild } from '../../storybook/previewBuild.js';

const config: StorybookConfig = {
  stories: ['../stories/**/*.stories.@(ts|tsx)'],
  staticDirs: ['./public'],
  framework: {
    name: '@storybook/react-vite',
    options: {
      builder: {
        viteConfigPath: fileURLToPath(
          new URL('../vite.config.ts', import.meta.url),
        ),
      },
    },
  },
  viteFinal(config) {
    return mergeConfig(config, {
      ...previewBuild,
      server: {
        watch: {
          ignored: ['**/storybook-static/**'],
        },
      },
    });
  },
};

export default config;
