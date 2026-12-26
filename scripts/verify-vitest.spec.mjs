import { expect, it } from 'vitest';

import { executedModules, verifyVitest } from './verify-vitest.mjs';

const file = 'packages/system-worker/tests/recovery.workerd.spec.ts';
const first = { projectName: 'workerd/first', file };
const second = { projectName: 'workerd/second', file };

it('reports a repeated variant and the one it displaced even when totals match', () => {
  expect(() => verifyVitest([first, second], [first, first])).toThrow(
    `Duplicate workerd/first ${file}\nMissing workerd/second ${file}`,
  );
});

it('compares only completed modules from the selected revision and attempt', () => {
  const log = [
    `job 1: vitest-module abc/42/1 ${JSON.stringify(first)}`,
    `job 2: vitest-module def/42/2 ${JSON.stringify(second)}`,
    `job 1: vitest-module abc/42/2 ${JSON.stringify(second)}`,
    `job 2: vitest-module abc/42/2 ${JSON.stringify(first)}`,
  ].join('\n');
  const actual = executedModules(log, 'abc/42/2');
  expect(actual).toEqual([second, first]);
  verifyVitest([first, second], actual);
});
