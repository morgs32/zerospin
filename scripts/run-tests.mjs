import { spawnSync } from 'node:child_process';

function run(args) {
  const result = spawnSync('pnpm', args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode ??= result.status ?? 1;
}

const vitestArgs = process.argv.slice(2);
run(['exec', 'vitest', 'run', ...vitestArgs]);

// Arguments after `nx run zerospin:test --` select a Vitest invocation.
if (vitestArgs.length === 0) {
  run(['--dir', 'examples/list-system', 'run', 'test:stories']);
  run(['--dir', 'packages/browser', 'run', 'test:browser']);
  run(['--dir', 'packages/browser', 'run', 'test:standalone-sync']);
}
