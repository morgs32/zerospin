import { defineConfig } from '@playwright/test';

const fixture = new URL(
  '/@fs' + new URL('./dist/index.html', import.meta.url).pathname,
  'https://tic-tac-toe.zerospin.localhost',
);

export default defineConfig({
  testDir: '.',
  use: { baseURL: fixture.href, browserName: 'chromium', headless: true },
  webServer: {
    command: 'pnpm exec portless tic-tac-toe.zerospin pnpm run dev:app',
    cwd: '../../../../examples/tic-tac-toe',
    env: { PORTLESS_PORT: '443', PORTLESS_HTTPS: '1', PORTLESS_WILDCARD: '1' },
    url: fixture.href,
    reuseExistingServer: true,
    ignoreHTTPSErrors: true,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  },
});
