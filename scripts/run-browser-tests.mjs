import { spawnSync } from 'node:child_process';

function run(args) {
  const result = spawnSync('pnpm', args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode ??= result.status ?? 1;
}

run(['--dir', 'examples/list-system', 'run', 'test:stories']);
run(['--dir', 'packages/browser', 'run', 'test:browser']);
run(['--dir', 'packages/browser', 'run', 'test:standalone-sync']);
