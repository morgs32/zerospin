import { matchesGlob } from 'node:path';

import { expect, it } from 'vitest';

import { createNodes } from './nx-test-targets.mjs';

const method = 'packages/first/src/parse/parse.spec.ts';
const view = 'packages/first/tests/view.spec.tsx';
const example = 'examples/second/tests/api/read.spec.ts';

it.each([
  {
    specs: [method, view, example],
    owners: ['packages/first', 'examples/second'],
  },
  { specs: [view, example], owners: ['packages/first', 'examples/second'] },
  { specs: [example], owners: ['examples/second'] },
  { specs: ['packages/sdk/tests/consumer.spec.mjs'], owners: ['packages/sdk'] },
  {
    specs: [
      'packages/first/dist/parse.spec.ts',
      'scripts/root.spec.mjs',
      'packages/browser/tests/browser/host.spec.mjs',
      'examples/tic-tac-toe/tests/browser/command-installation.spec.mjs',
    ],
    owners: [],
  },
])(
  'infers one scoped test command per owner for $specs',
  async ({ specs, owners }) => {
    const [pattern, infer] = createNodes;
    const files = specs.filter(file => matchesGlob(file, pattern));
    const nodes = await infer(files, {}, { workspaceRoot: process.cwd() });
    expect(
      nodes.map(([, { projects }]) => {
        const [root] = Object.keys(projects);
        const { targets } = projects[root];
        expect(targets['ci-vitest-1']).toMatchObject({
          cache: false,
          options: {
            command: 'vitest run',
            env: { ZEROSPIN_TEST_OWNER: root },
          },
        });
        return targets.test.options.env.ZEROSPIN_TEST_OWNER;
      }),
    ).toEqual(owners);
  },
);
