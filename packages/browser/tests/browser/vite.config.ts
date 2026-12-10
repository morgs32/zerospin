import { defineConfig } from 'vite';

export default defineConfig({
  cacheDir: 'node_modules/.vite',
  // The SharedWorker starts after the page loads. Scan it up front to avoid a mid-test reload.
  optimizeDeps: { entries: ['index.html', '../aggregate-host.worker.ts'] },
  server: { host: '127.0.0.1', port: 0, strictPort: false },
});
