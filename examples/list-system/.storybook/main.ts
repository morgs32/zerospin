import type { StorybookConfig } from '@storybook/react-vite';
import { mergeConfig } from 'vite';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  addons: ['@storybook/addon-vitest'],
  viteFinal(config) {
    return mergeConfig(config, {
      server: {
        allowedHosts: ['list-system.zerospin.localhost'],
        ...(process.env.PORTLESS_URL ? { hmr: { clientPort: 443 } } : {}),
      },
    });
  },
};

export default config;
