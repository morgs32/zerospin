import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import {
  BaseSequencer,
  type Reporter,
  type ResolvedConfig,
  type TestSpecification,
} from 'vitest/node';

import { partition } from './scripts/vitest-partition.mts';
import { workerdProjects, workerdTimings } from './vitest.workerd.config.mts';

function projectFile(module: Pick<TestSpecification, 'project' | 'moduleId'>) {
  return {
    projectName: module.project.name,
    file: relative(process.cwd(), module.moduleId),
  };
}

class DurationSequencer extends BaseSequencer {
  override async shard(specifications: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const { durations } = JSON.parse(
      readFileSync(
        new URL('./scripts/vitest-timings.json', import.meta.url),
        'utf8',
      ),
    );
    const pairs = specifications.map(specification => ({
      ...projectFile(specification),
      specification,
    }));
    return partition(pairs, durations, count)[index - 1]!.map(
      pair => pair.specification,
    );
  }
}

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
        ...projectFile(module),
        durationMs,
        fixtureMs: fixture?.fixtureMs,
        collectMs: Math.round(collectDuration),
        testMs: Math.round(duration),
      };
      console.log(`vitest-module ${run} ${JSON.stringify(pair)}`);
    },
    onTestRunEnd() {
      if (!shard) return;
      const elapsed = {
        ...shard,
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
      ...(process.env.NX_TASK_TARGET_TARGET === 'ci-vitest' && {
        sequence: { sequencer: DurationSequencer },
      }),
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
