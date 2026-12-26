import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import type { Reporter, ResolvedConfig } from 'vitest/node';

import { workerdProjects, workerdTimings } from './vitest.workerd.config.mts';

export default defineConfig(props => {
  const { mode } = props;
  const owner = process.env.ZEROSPIN_TEST_OWNER;
  const scriptsOnly = owner === 'scripts';
  const scope = owner ?? '{packages,examples}/*';
  const shopping = 'examples/shopping';
  const components = shopping + '/{src,tests}/**/*.spec.tsx';
  const profile = mode === 'profile';
  const run = process.env.ZEROSPIN_VITEST_RUN;
  const verify = process.env.ZEROSPIN_VERIFY_VITEST === '1';
  const github = process.env.GITHUB_ACTIONS === 'true';
  let shard: ResolvedConfig['shard'];
  let startupMs = 0;
  const execution: Reporter = {
    onInit(vitest) {
      shard = vitest.config.shard;
    },
    onTestRunStart() {
      startupMs = Math.round(performance.now());
    },
    onTestModuleEnd(module) {
      if (module.state() !== 'passed' && module.state() !== 'failed') return;
      const fixture = workerdTimings.get(module.project.name);
      const {
        environmentSetupDuration,
        prepareDuration,
        setupDuration,
        collectDuration,
        duration,
      } = module.diagnostic();
      // Workerd timing spans fixture bundling and Miniflare startup. For
      // other pools use Vitest's non-overlapping phases including transforms.
      const durationMs = Math.ceil(
        fixture
          ? performance.now() - fixture.start
          : environmentSetupDuration +
              prepareDuration +
              setupDuration +
              collectDuration +
              duration,
      );
      const pair = {
        projectName: module.project.name,
        file: relative(process.cwd(), module.moduleId),
        durationMs,
        fixtureMs: fixture?.fixtureMs,
        collectMs: Math.round(collectDuration),
        testMs: Math.round(duration),
      };
      console.log(`vitest-module ${run} ${JSON.stringify(pair)}`);
    },
    async onTestRunEnd() {
      const peak = await readFile('/sys/fs/cgroup/memory.peak', 'utf8').catch(
        () => undefined,
      );
      const elapsed = {
        ...shard,
        owner,
        node: process.version,
        peakBytes: peak && Number(peak),
        startupMs,
        durationMs: Math.round(performance.now()),
      };
      console.log(`vitest-shard ${run} ${JSON.stringify(elapsed)}`);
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
      ...((github || run || verify) && {
        reporters: [
          ...(github ? ['verbose', 'github-actions'] : ['default']),
          ...(run ? [execution] : []),
          ...(verify ? ['./scripts/verify-worker.mjs'] : []),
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
