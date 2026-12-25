import { fileURLToPath } from 'node:url';

import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';

import { workerdProjects } from './vitest.workerd.config.mts';

export default defineConfig(props => {
  const { mode } = props;
  const profile = mode === 'profile';
  const env = { ZEROSPIN_PROFILE: profile ? '1' : '0' };
  const workerConditions = [
    'module',
    'browser',
    'development|production',
    'workerd',
    'worker',
    'zerospin-profile',
  ];

  return {
    test: {
      ...(process.env.GITHUB_ACTIONS === 'true'
        ? {
            reporters: ['verbose', 'github-actions'],
            silent: 'passed-only' as const,
          }
        : {}),
      projects: [
        {
          ...(profile
            ? {
                ssr: {
                  resolve: {
                    conditions: [
                      'module',
                      'node',
                      'development|production',
                      'zerospin-profile',
                    ],
                  },
                },
              }
            : {}),
          resolve: {
            alias: {
              '@zerospin/agent-worker/runtime/makeAgentImport': fileURLToPath(
                new URL(
                  './packages/agent-worker/src/runtime/makeAgentImport.ts',
                  import.meta.url,
                ),
              ),
              '@zerospin/owner-release-worker': fileURLToPath(
                new URL('./packages/owner-release-worker/src', import.meta.url),
              ),
            },
          },
          test: {
            name: 'node',
            environment: 'node',
            env,
            exclude: [...configDefaults.exclude, '**/*.workerd.spec.ts'],
            include: [
              'scripts/*.spec.mjs',
              'examples/shopping/tests/*.spec.ts',
              'examples/team-chatroom/tests/*.spec.ts',
              'examples/tic-tac-toe/tests/*.spec.ts',
              'examples/username/tests/*.spec.ts',
              'packages/sdk/tests/*.spec.mjs',
              'packages/core/tests/*.spec.ts',
              'examples/error-contracts/tests/*.spec.ts',
              'packages/browser/tests/*.spec.ts',
              'packages/native/tests/*.spec.ts',
              'packages/media-library/tests/*.spec.ts',
              'packages/cli/tests/*.spec.ts',
              'packages/react/tests/*.spec.tsx',
              'packages/storybook/tests/*.spec.{ts,tsx}',
              'packages/system-worker/tests/**/*.spec.ts',
            ],
          },
        },
        {
          resolve: {
            alias: {
              '@': fileURLToPath(
                new URL('./examples/shopping/src', import.meta.url),
              ),
            },
          },
          test: {
            name: 'shopping-components',
            environment: 'jsdom',
            include: ['examples/shopping/tests/*.spec.tsx'],
          },
        },
        ...workerdProjects.map(project =>
          mergeConfig(project, {
            ...(profile
              ? {
                  resolve: { conditions: workerConditions },
                  ssr: { resolve: { conditions: workerConditions } },
                }
              : {}),
            test: { env },
          }),
        ),
      ],
    },
  };
});
