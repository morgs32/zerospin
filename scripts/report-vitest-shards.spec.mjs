import { expect, it } from 'vitest';

import { imbalanceWarning } from './report-vitest-shards.mjs';

const run = 'abc/42/1';
const first = 'vitest-shard abc/42/1 {"index":1,"count":2,"durationMs":1200}';
const second = 'vitest-shard abc/42/1 {"index":2,"count":2,"durationMs":799}';

it('reports all shard durations and the refresh command just above 120%', () => {
  const log = [second, first].join('\n');
  expect(imbalanceWarning(log, run)).toBe(
    'Vitest shards for abc/42/1 took 1200, 799 ms. Refresh with gh run view 42 --attempt 1 --log | node scripts/vitest-shards.mjs abc/42/1',
  );
});

it.each([
  ['equal', [first, second.replace('799', '1200')]],
  ['exactly 120%', [first, second.replace('799', '800')]],
  ['missing a shard', [first, second.replace('"count":2', '"count":3')]],
  ['fractional index', [first, second.replace('"index":2', '"index":1.5')]],
  ['zero index', [first, second.replace('"index":2', '"index":0')]],
  ['index beyond count', [first, second.replace('"index":2', '"index":3')]],
  ['duplicate index', [first, second.replace('"index":2', '"index":1')]],
  ['mixed attempts', [first, second.replace('/1 ', '/2 ')]],
  ['mixed revisions', [first, second.replace('abc', 'def')]],
  ['mixed runs', [first, second.replace('/42/', '/43/')]],
  ['no data', []],
  ['fractional duration', [first, second.replace('799', '798.5')]],
  ['zero duration', [first, second.replace('799', '0')]],
  ['truncated log', [first, second.slice(0, -1)]],
])('stays quiet for %s', (_, records) => {
  expect(imbalanceWarning(records.join('\n'), run)).toBeUndefined();
});
