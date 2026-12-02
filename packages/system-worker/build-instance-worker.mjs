import { writeFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';

import { build } from 'esbuild';

const supportedBundleVersions = [2];
const { outputFiles } = await build({
  entryPoints: ['src/InstanceWorker.ts'],
  banner: {
    js:
      '// zerospin-bundle-versions=' +
      JSON.stringify(supportedBundleVersions) +
      '\n// zerospin-hosted-binding-proofs=1',
  },
  bundle: true,
  write: false,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  conditions: ['workerd', 'worker'],
  external: ['cloudflare:*', 'node:*', ...builtinModules],
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: true,
  keepNames: true,
});

await writeFile(
  'dist/InstanceWorker.mjs',
  'export const supportedBundleVersions = ' +
    JSON.stringify(supportedBundleVersions) +
    ';\nexport const javascript = ' +
    JSON.stringify(outputFiles[0].text) +
    ';\n',
);
