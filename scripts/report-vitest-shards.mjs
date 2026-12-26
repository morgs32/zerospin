import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

export function imbalanceWarning(log, run) {
  const marker = `vitest-shard ${run} `;
  const rows = stripVTControlCharacters(log)
    .split('\n')
    .filter(line => line.includes(marker));
  if (rows.length < 2) return;
  const durations = new Array(rows.length);
  for (const line of rows) {
    let record;
    try {
      record = JSON.parse(line.slice(line.indexOf(marker) + marker.length));
    } catch {
      return;
    }
    if (record?.count !== rows.length) return;
    const { index, durationMs } = record;
    if (
      !Number.isInteger(index) ||
      index < 1 ||
      index > rows.length ||
      durations[index - 1] !== undefined ||
      !Number.isSafeInteger(durationMs) ||
      durationMs <= 0
    ) {
      return;
    }
    durations[index - 1] = durationMs;
  }
  const total = durations.reduce((sum, value) => sum + value, 0);
  if (5 * rows.length * Math.max(...durations) <= 6 * total) return;
  const [, id, attempt] = run.split('/');
  return `Vitest shards for ${run} took ${durations.join(', ')} ms. Refresh with gh run view ${id} --attempt ${attempt} --log | node scripts/vitest-shards.mjs ${run}`;
}

if (import.meta.main) {
  const log = readFileSync(0, 'utf8');
  const { COMMITS, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = process.env;
  for (const commit of JSON.parse(COMMITS)) {
    const run = `${commit}/${GITHUB_RUN_ID}/${GITHUB_RUN_ATTEMPT}`;
    const warning = imbalanceWarning(log, run);
    if (warning) console.log(`::warning::${warning}`);
  }
}
