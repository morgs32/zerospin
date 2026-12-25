import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  build: {
    lib: {
      entry: ['aggregate-host.driver.ts', 'team-chatroom.driver.ts'],
      formats: ['es'],
      fileName: (_, name) => name + '.js',
    },
  },
  worker: { format: 'es' },
});
