import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';

export const createNodes = [
  '{packages,examples}/*/{src,tests}/**/*.spec.{ts,tsx,mjs}',
  (files, options, { workspaceRoot }) => {
    const owners = new Map();
    for (const file of files) {
      const root = file.split('/').slice(0, 2).join('/');
      // Bun.WebView owns the browser harness, including its .spec.mjs files.
      if (file.startsWith(root + '/tests/browser/') && file.endsWith('.mjs'))
        continue;
      owners.set(root, file);
    }

    return Array.from(owners, ([root, file]) => [
      file,
      { projects: { [root]: testProject(workspaceRoot, root) } },
    ]);
  },
];

function testProject(workspaceRoot, root) {
  // Standalone examples such as error-contracts have no project manifest.
  const hasManifest = ['package.json', 'project.json'].some(file =>
    existsSync(join(workspaceRoot, root, file)),
  );
  return {
    ...(!hasManifest && { name: basename(root) }),
    ...(root.startsWith('packages/') && { tags: ['test-library'] }),
    targets: {
      ...ciVitestTasks(root),
      test: {
        cache: true,
        executor: 'nx:run-commands',
        options: {
          env: { ZEROSPIN_TEST_OWNER: root },
          commands: [
            {
              command: 'node scripts/typecheck-owner.mjs',
              forwardAllArgs: false,
            },
            'vitest run',
          ],
          parallel: false,
        },
      },
    },
  };
}

function ciVitestTasks(root) {
  const tasks = {};
  const shards = root === 'packages/system-worker' ? 8 : 1;
  for (let index = 1; index <= shards; index++) {
    tasks[`ci-vitest-${index}`] = {
      cache: false,
      executor: 'nx:run-commands',
      options: {
        env: { ZEROSPIN_TEST_OWNER: root, ZEROSPIN_VERIFY_VITEST: '1' },
        command:
          shards === 1 ? 'vitest run' : `vitest run --shard=${index}/${shards}`,
      },
    };
  }
  return tasks;
}

// Multi-project commands schedule owner suites separately. The root task
// still owns script tests, workspace typing and browser checks.
export function preTasksExecution(options, { argv }) {
  process.env.ZEROSPIN_TEST_MULTI = ['run-many', 'affected'].includes(argv[2])
    ? '1'
    : '0';
}
