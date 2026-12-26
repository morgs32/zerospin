import { expect, it } from 'vitest';

import { partition } from './vitest-partition.mts';

const file = 'tests/service.workerd.spec.ts';
const first = { projectName: 'workerd/a', file };
const second = { projectName: 'workerd/b', file };
const left = { projectName: 'node', file: 'left.spec.ts' };
const right = { projectName: 'node', file: 'right.spec.ts' };
const added = { projectName: 'node', file: 'added.spec.ts' };
const durations = {
  'workerd/a': { [file]: 24 },
  'workerd/b': { [file]: 17 },
  node: { [left.file]: 6, [right.file]: 6, 'obsolete.spec.ts': 1000 },
};

const measured = [right, second, first, left];

it.each([
  ['project ties without timings', [second, first], {}, [[first], [second]]],
  [
    'longest first with tied paths',
    measured,
    durations,
    [[first], [second, left, right]],
  ],
  [
    'unknown pair and a stale weight',
    [...measured, added],
    durations,
    [
      [added, second],
      [first, left, right],
    ],
  ],
])('balances %s', (_, inventory, timings, expected) => {
  expect(partition(inventory, timings, 2)).toEqual(expected);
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
