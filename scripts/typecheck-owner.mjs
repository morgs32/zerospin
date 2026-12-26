import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const owner = resolve(process.env.ZEROSPIN_TEST_OWNER);
const directory = mkdtempSync('node_modules/.test-types-');
try {
  const config = join(directory, 'tsconfig.json');
  writeFileSync(
    config,
    JSON.stringify({
      extends: resolve('tsconfig.tests.json'),
      include: [
        ...['ts', 'tsx'].flatMap(ext => [
          owner + '/tests/**/*.' + ext,
          owner + '/src/**/*.spec.' + ext,
        ]),
        resolve('examples/*/src/cloudflare-workers.d.ts'),
        ...(owner.endsWith('/system-worker')
          ? [resolve('vitest.workerd.config.mts')]
          : []),
      ],
    }),
  );
  const result = spawnSync('tsc', ['-p', config], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
