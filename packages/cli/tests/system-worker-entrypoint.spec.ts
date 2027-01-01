import { build } from 'esbuild';
import { expect, it } from 'vitest';

import { makeSystemWorkerEntrypoint } from '../dist/deploy/utils/makeSystemWorkerEntrypoint.js';

it.for([false, true])(
  'bundles the serving entrypoint with the current System namespaces (packaged: %s)',
  async packaged => {
    const result = await build({
      stdin: {
        contents: makeSystemWorkerEntrypoint('./framework.mjs', packaged),
      },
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
    expect(output?.exports.toSorted()).toEqual([
      'AggregateChain',
      'InstanceRouter',
      'ServiceActorChain',
      'ServiceActorExposedArchive',
      'ServiceChain',
      'SystemRepo',
      'default',
    ]);
  },
);
