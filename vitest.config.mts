import { fileURLToPath } from 'node:url';

import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';

import { workerdProjects } from './vitest.workerd.config.mts';

export default defineConfig(props => {
  const { mode } = props;
  const owner = process.env.ZEROSPIN_TEST_OWNER;
  const scriptsOnly = owner === 'scripts';
  const scope = owner ?? '{packages,examples}/*';
  const shopping = 'examples/shopping';
  const components = shopping + '/{src,tests}/**/*.spec.tsx';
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
            exclude: [
              ...configDefaults.exclude,
              '**/*.workerd.spec.ts',
              components,
              'packages/browser/tests/browser/**/*.spec.mjs',
            ],
            include: [
              ...(!owner || scriptsOnly ? ['scripts/*.spec.mjs'] : []),
              ...(scriptsOnly
                ? []
                : [scope + '/{src,tests}/**/*.spec.{ts,tsx,mjs}']),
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
            include: !owner || owner === shopping ? [components] : [],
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
