import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { createServer } from 'vite';

const wrangler = createRequire(resolve('packages/cli/package.json')).resolve(
  'wrangler',
);
const { Miniflare, convertV4MiniflareOptions } =
  createRequire(wrangler)('miniflare');
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const config = await vite.ssrLoadModule(resolve('vitest.workerd.config.mts'));
const workers = await config.teamBrowserWorkers().finally(() => vite.close());
workers[0].serviceBindings.BROWSER_ASSETS = {
  disk: { path: resolve('packages/browser/tests/browser/dist') },
};
const fixture = new Miniflare(
  convertV4MiniflareOptions({ port: Number(process.env.PORT), workers }),
);
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, async () => {
    await fixture.dispose();
    process.exit(0);
  });
}
await fixture.ready;
