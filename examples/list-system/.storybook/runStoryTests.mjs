import { spawnSync } from 'node:child_process';

import {
  cliVitestPort,
  storybookUrl,
  storyTestProxyPath,
} from './storyTestOrigin.ts';

// An open Storybook forwards the test context to Vitest. Otherwise Portless
// can route this same hostname directly to Vitest for the duration of the run.
const index = await fetch(new URL('index.json', storybookUrl), {
  signal: AbortSignal.timeout(3_000),
}).catch(() => undefined);
const useStorybook =
  index?.ok && index.headers.get('content-type')?.includes('application/json');
await index?.body?.cancel();
if (useStorybook) {
  const proxy = await fetch(new URL(storyTestProxyPath, storybookUrl), {
    signal: AbortSignal.timeout(3_000),
  });
  await proxy.body?.cancel();
  if (proxy.status !== 204) {
    throw new Error(
      `Restart List System Storybook from this checkout to enable Vitest at ${storybookUrl.origin}.`,
    );
  }
}
const args = ['run', '--config', 'vitest.config.ts', ...process.argv.slice(2)];
const run = useStorybook
  ? spawnSync('vitest', args, { stdio: 'inherit' })
  : spawnSync(
      'portless',
      [
        'list-system.zerospin',
        '--app-port',
        String(cliVitestPort),
        'vitest',
        ...args,
      ],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          PORTLESS_PORT: '443',
          PORTLESS_HTTPS: '1',
          PORTLESS_WILDCARD: '1',
        },
      },
    );
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
