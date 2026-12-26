import { readFileSync, writeFileSync } from 'node:fs';

import { mapValues, sortBy } from 'es-toolkit';

import { discover, executedModules, verifyVitest } from './verify-vitest.mjs';

export function generateTimings(discovery, log, run) {
  const observed = executedModules(log, run);
  verifyVitest(discovery, observed);
  for (const { projectName, file, durationMs } of observed) {
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
      throw new Error(`Invalid duration for ${projectName} ${file}`);
    }
  }

  const sorted = sortBy(observed, ['projectName', 'file']);
  return {
    run,
    durations: mapValues(
      Object.groupBy(sorted, pair => pair.projectName),
      pairs =>
        Object.fromEntries(
          pairs.map(({ file, durationMs }) => [file, durationMs]),
        ),
    ),
  };
}

if (import.meta.main) {
  const [run] = process.argv.slice(2);
  if (!run) throw new Error('Specify commit/run/attempt');
  const timings = generateTimings(discover(), readFileSync(0, 'utf8'), run);
  writeFileSync(
    new URL('./vitest-timings.json', import.meta.url),
    JSON.stringify(timings, null, 2) + '\n',
  );
}
