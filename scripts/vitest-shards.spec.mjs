import { expect, it } from 'vitest';

import { generateTimings } from './vitest-shards.mjs';

const file = 'tests/service.workerd.spec.ts';
const first = { projectName: 'workerd/a', file };
const second = { projectName: 'workerd/b', file };
const run = 'abc/42/1';

it('regenerates the same weights from one complete attempt in any log order', () => {
  const records = [
    `vitest-module ${run} ${JSON.stringify({ ...first, durationMs: 24 })}`,
    `vitest-module ${run} ${JSON.stringify({ ...second, durationMs: 17 })}`,
    `vitest-module abc/42/2 ${JSON.stringify({ ...first, durationMs: 85 })}`,
  ];
  const discovery = [first, second];
  const timings = generateTimings(discovery, records.join('\n'), run);
  expect(timings).toEqual({
    run,
    durations: { 'workerd/a': { [file]: 24 }, 'workerd/b': { [file]: 17 } },
  });
  expect(
    JSON.stringify(
      generateTimings(discovery, records.toReversed().join('\n'), run),
    ),
  ).toBe(JSON.stringify(timings));
});

it.each([
  [
    'missing variant',
    [first, second],
    { ...first, durationMs: 24 },
    `Missing ["workerd/b","${file}"]`,
  ],
  [
    'zero duration',
    [first],
    { ...first, durationMs: 0 },
    `Invalid duration for workerd/a ${file}`,
  ],
  ['unmeasured pair', [first], first, `Invalid duration for workerd/a ${file}`],
])('rejects a %s when regenerating', (_, discovery, record, error) => {
  const log = `vitest-module ${run} ${JSON.stringify(record)}`;
  expect(() => generateTimings(discovery, log, run)).toThrow(new Error(error));
});
