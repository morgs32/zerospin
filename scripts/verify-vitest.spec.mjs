import { expect, it } from 'vitest';

import { executedModules, verifyVitest } from './verify-vitest.mjs';

const file = 'packages/system-worker/tests/recovery.workerd.spec.ts';
const first = { projectName: 'workerd/first', file };
const second = { projectName: 'workerd/second', file };

it.each([
  {
    name: 'a duplicate replacing another workerd variant',
    discovered: [first, second],
    actual: [first, first],
    error: `Duplicate ["workerd/first","${file}"]\nMissing ["workerd/second","${file}"]`,
  },
  {
    name: 'an extra variant',
    discovered: [first],
    actual: [first, second],
    error: `Unexpected ["workerd/second","${file}"]`,
  },
  ...[[], [first, first]].map(discovered => ({
    name: discovered.length ? 'duplicate discovery' : 'empty discovery',
    discovered,
    actual: discovered,
    error: 'Workspace discovery must contain unique project/file pairs',
  })),
])('rejects $name', ({ discovered, actual, error }) => {
  expect(() => verifyVitest(discovered, actual)).toThrow(new Error(error));
});

it('compares only completed modules from the selected revision and attempt', () => {
  const log = [
    `job 1: vitest-module abc/42/1 ${JSON.stringify(first)}`,
    `job 1: vitest-module abc/43/2 ${JSON.stringify(second)}`,
    `job 2: vitest-module def/42/2 ${JSON.stringify(second)}`,
    `job 1: vitest-module abc/42/2 ${JSON.stringify(second)}`,
    `job 2: vitest-module abc/42/2 ${JSON.stringify(first)}`,
  ].join('\n');
  const actual = executedModules(log, 'abc/42/2');
  expect(actual).toEqual([second, first]);
  verifyVitest([first, second], actual);
});

it('distinguishes a space in a project name from a space in the path', () => {
  const variants = [
    { projectName: 'node extra', file: 'test.spec.ts' },
    { projectName: 'node', file: 'extra test.spec.ts' },
  ];
  verifyVitest(variants, variants.toReversed());
});
