import { expect, it } from 'vitest';

import { partition } from '../vitest.shards.mts';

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
  expect(() => generateTimings(discovery, records[0], run)).toThrow('Missing');
  expect(() =>
    generateTimings(
      [first],
      `vitest-module ${run} ${JSON.stringify(first)}`,
      run,
    ),
  ).toThrow('Invalid duration');
});

const left = { projectName: 'node', file: 'left.spec.ts' };
const right = { projectName: 'node', file: 'right.spec.ts' };
const added = { projectName: 'node', file: 'added.spec.ts' };
const durations = {
  'workerd/a': { [file]: 24 },
  'workerd/b': { [file]: 17 },
  node: { [left.file]: 6, [right.file]: 6, 'obsolete.spec.ts': 1000 },
};

it('assigns the longest pair to the lightest shard and breaks ties by project, path and shard index', () => {
  const pairs = [right, second, first, left];
  expect(partition([second, first], {}, 2)).toEqual([[first], [second]]);
  expect(partition(pairs, durations, 2)).toEqual([
    [first],
    [second, left, right],
  ]);
  expect(partition([...pairs, added], durations, 2)).toEqual([
    [added, second],
    [first, left, right],
  ]);
});

it.each([4, 5, 6])(
  'assigns each discovered pair once across %i shards',
  count => {
    const pairs = [
      second,
      first,
      left,
      right,
      added,
      { ...added, file: 'new.spec.ts' },
      { ...added, file: 'another.spec.ts' },
    ];
    const shards = partition(pairs, durations, count);
    expect(shards).toHaveLength(count);
    expect(shards.every(shard => shard.length)).toBe(true);
    expect(shards).toEqual(partition(pairs.toReversed(), durations, count));
    expect(shards.flat()).toHaveLength(pairs.length);
    expect(shards.flat()).toEqual(expect.arrayContaining(pairs));
  },
);
