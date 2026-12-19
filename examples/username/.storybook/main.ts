import type { StorybookConfig } from '@storybook/react-vite';
import { mergeConfig } from 'vite';

import { previewBuild } from '../../../packages/storybook/previewBuild.ts';

import { avatarApiPlugin } from './avatarApiPlugin.ts';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  viteFinal(config) {
    const hmr = config.server?.hmr;
    const storybookServer = typeof hmr === 'object' ? hmr.server : undefined;
    return mergeConfig(config, {
      ...previewBuild,
      plugins: [...previewBuild.plugins, avatarApiPlugin()],
      server: {
        // Storybook owns the HTTP server. Attach the Aggregate subscription upgrade to it.
        ...(storybookServer && { middlewareMode: { server: storybookServer } }),
        allowedHosts: ['username.zerospin.localhost'],
        proxy: {
          '^/username-system(?:/?$|/ws-aggregate-session-commands(?:\\?|$))': {
            target: 'http://127.0.0.1:12041',
            ws: true,
            rewrite: (path: string) =>
              path.replace(/^\/username-system/, '') || '/',
          },
        },
        ws: { clientPort: 443 },
      },
    });
  },
};

// oxlint-disable-next-line import/no-default-export -- Storybook reads the default export.
export default config;
