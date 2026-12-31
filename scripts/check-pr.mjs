import { spawnSync } from 'node:child_process';

import { selectVitestGroups, vitestGroups } from './ci-vitest.mjs';

export function checkPr(args) {
  const groups = args[0] === '--' ? args.slice(1) : args;
  if (args.length && !groups.length) {
    throw new Error(
      'Specify a Vitest group after --, or omit -- to run all checks',
    );
  }
  const nxArgs = groups.length
    ? [
        'run',
        'zerospin:ci-vitest',
        '--outputStyle=stream',
        '--',
        ...selectVitestGroups(groups, vitestGroups()),
      ]
    : [
        'run-many',
        '-t',
        'format:check',
        'lint',
        'ts',
        'test-types',
        'ci-vitest',
        '--exclude=@zerospin/swift',
        '--outputStyle=stream',
      ];
  const result = spawnSync('pnpm', ['exec', 'nx', ...nxArgs], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (import.meta.main) {
  try {
    process.exitCode = checkPr(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
