import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mergeConfig, type UserConfig } from 'vite';

import { modelSpecPlugin } from './modelSpecPlugin.js';

export const stories = [
  fileURLToPath(new URL('./Models.stories.js', import.meta.url)),
];

export function viteFinal(
  config: UserConfig,
  options: { configDir: string; configFile: string },
): UserConfig {
  return mergeConfig(config, {
    plugins: [modelSpecPlugin(resolve(options.configDir, options.configFile))],
  });
}
