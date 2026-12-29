import { spawnSync } from 'node:child_process';

function run(args) {
  const result = spawnSync('pnpm', args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode ??= result.status ?? 1;
}

const vitestArgs = process.argv.slice(2);
if (process.env.ZEROSPIN_TEST_MULTI === '1')
  process.env.ZEROSPIN_TEST_OWNER = 'scripts';
run(['exec', 'vitest', 'run', ...vitestArgs]);

// Arguments after `nx run zerospin:test --` select a Vitest invocation.
if (vitestArgs.length === 0) {
  await import('./run-browser-tests.mjs');
}
