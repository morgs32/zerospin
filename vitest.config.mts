import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import { experimental_getRunnerTask, type Reporter } from 'vitest/node';

import { workerdProjects } from './vitest.workerd.config.mts';

export default defineConfig(props => {
  const { mode } = props;
  const owner = process.env.ZEROSPIN_TEST_OWNER;
  const scriptsOnly = owner === 'scripts';
  const scope = owner ?? '{packages,examples}/*';
  const shopping = 'examples/shopping';
  const components = shopping + '/{src,tests}/**/*.spec.tsx';
  const profile = mode === 'profile';
  const run = process.env.ZEROSPIN_VITEST_RUN;
  const github = process.env.GITHUB_ACTIONS === 'true';
  const execution: Reporter = {
    onTestRunStart(specs) {
      for (const spec of specs) console.log('DISCOVER',JSON.stringify([spec.project.name,relative(process.cwd(),spec.moduleId)]))
    },
    onTestModuleEnd(module) {
      console.log('RESULT',JSON.stringify([module.project.name,relative(process.cwd(),module.moduleId),module.state(),experimental_getRunnerTask(module).collectFetchDuration,experimental_getRunnerTask(module).setupFetchDuration]))
      for (const t of module.children.allTests()) console.log('CASE958',JSON.stringify([module.project.name,relative(process.cwd(),module.moduleId),t.fullName,t.result().state,t.diagnostic()?.duration]))
      if (module.state() !== 'passed' && module.state() !== 'failed') return;
      const pair = {
        projectName: module.project.name,
        file: relative(process.cwd(), module.moduleId),
      };
      console.log(`vitest-module ${run} ${JSON.stringify(pair)}`);
    },
  };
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
      ...(github && { silent: 'passed-only' as const }),
      ...((github || run) && {
        reporters: [
          ...(github ? ['verbose', 'github-actions'] : ['default']),
          ...(run ? [execution] : []),
        ],
      }),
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
              scope + '/tests/browser/**/*.spec.mjs',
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
