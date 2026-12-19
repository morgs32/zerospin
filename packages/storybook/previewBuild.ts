import type { UserConfig } from 'vite';

const runtime = {
  name: 'storybook-runtime',
  test: /\/storybook\/dist\/preview\/runtime\.js$/,
};
const runtimeLimitKB = 850;
const sessionChunks = [
  { name: 'effect', test: /\/node_modules\/effect\// },
  { name: 'drizzle', test: /\/node_modules\/drizzle-orm\// },
  { name: 'zerospin-core', test: /\/packages\/core\/dist\// },
  { name: 'sqlite', test: /\/node_modules\/wa-sqlite\// },
];

export const previewBuild = {
  plugins: [
    {
      name: 'storybook-chunk-budget',
      apply: 'build',
      enforce: 'post',
      generateBundle(_, bundle) {
        for (const file of Object.values(bundle)) {
          // Vite emits SharedWorker scripts as assets, outside its chunk checks.
          if (file.type === 'asset' && !file.fileName.endsWith('.js')) continue;
          if (file.type === 'chunk' && file.name === runtime.name) continue;
          const size = Buffer.byteLength(
            file.type === 'asset' ? file.source : file.code,
          );
          if (size <= 500_000) continue;
          if (file.type === 'chunk' && size > runtimeLimitKB * 1000) continue;
          this.warn(`${file.fileName} exceeds 500 kB (${size} bytes)`);
        }
      },
    },
  ],
  build: {
    // Storybook ships the preview runtime as a single prebundled module.
    chunkSizeWarningLimit: runtimeLimitKB,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            runtime,
            ...sessionChunks,
            { name: 'msw', test: /\/node_modules\/msw\// },
          ],
        },
      },
    },
  },
  worker: {
    format: 'es',
    rolldownOptions: {
      output: { codeSplitting: { groups: sessionChunks } },
    },
  },
} satisfies UserConfig;
