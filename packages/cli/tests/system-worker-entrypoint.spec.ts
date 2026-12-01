import { build } from 'esbuild';
import { expect, it } from 'vitest';

import { makeSystemWorkerEntrypoint } from '../dist/deploy/utils/makeSystemWorkerEntrypoint.js';

it('bundles the serving entrypoint with only the framework and System snapshot', async () => {
  const result = await build({
    stdin: { contents: makeSystemWorkerEntrypoint('./framework.mjs') },
    bundle: true,
    format: 'esm',
    external: ['./framework.mjs', './system-spec.txt'],
    metafile: true,
    write: false,
  });
  const output = Object.values(result.metafile.outputs)[0];
  expect(new Set(output?.imports.map(entry => entry.path))).toEqual(
    new Set(['./framework.mjs', './system-spec.txt']),
  );
});
