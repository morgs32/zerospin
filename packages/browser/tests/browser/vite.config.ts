import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  build: {
    lib: {
      entry: 'aggregate-host.driver.ts',
      formats: ['es'],
      fileName: () => 'aggregate-host.driver.js',
    },
  },
  worker: { format: 'es' },
});
