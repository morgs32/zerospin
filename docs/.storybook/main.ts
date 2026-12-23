import { fileURLToPath } from 'node:url';

import type { StorybookConfig } from '@storybook/nextjs-vite';
import { mergeConfig, type Plugin } from 'vite';

import { previewBuild } from '../../packages/storybook/previewBuild.ts';

const clientDirective = /^((?:\/\*.*\*\/\s*)*)['"]use client['"];?(?=\r?\n)/;
const clientComponents: Plugin = {
  name: 'storybook-client-components',
  apply: 'build',
  enforce: 'pre',
  transform(code, id) {
    // Storybook's preview runs entirely in the browser, including dependencies.
    if (/\.[cm]?[jt]sx?$/.test(id) && clientDirective.test(code)) {
      return code.replace(clientDirective, '$1');
    }
  },
};

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  staticDirs: ['../public'],
  framework: '@storybook/nextjs-vite',
  viteFinal: config =>
    mergeConfig(config, {
      ...previewBuild,
      plugins: [...previewBuild.plugins, clientComponents],
      tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
    }),
};

// oxlint-disable-next-line import/no-default-export -- Storybook loads the default configuration export.
export default config;
