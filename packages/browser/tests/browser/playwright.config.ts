import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  use: { browserName: 'chromium', headless: true },
  webServer: {
    command: 'vite',
    env: { FORCE_COLOR: '0' },
    wait: { stdout: /Local:\s+(?<aggregate_host_url>http:\/\/\S+)/ },
  },
});
