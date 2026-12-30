import { expect, it } from '@effect/vitest';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';

import { makeTx } from '../../drizzle/make/makeTx.ts';
import { runAuthoredCallback } from '../../execution/runAuthoredCallback.ts';
import { defineModel } from '../../models/defineModel.ts';
import { makeModel } from '../../models/make/makeModel.ts';
import {
  captureSelections,
  makeQueryDbVersion,
} from '../../models/make/makeQueryDbVersion.ts';
import { openHarnessDb } from '../../testing/systemHarness/openHarnessDb.ts';
import { makeProjectedReadModels } from '../readProjection.ts';

import { makeActorContractReadDb } from './makeActorContractReadDb.ts';
import {
  makeContractReadDb,
  scopeContractReadDb,
} from './makeContractReadDb.ts';

const folder = makeModel({
  definition: defineModel({ name: 'folder', abbreviation: 'fld' }),
  version: 1,
  indexes: [],
  attributes: {
    label: primitives.json({
      schema: Schema.String.pipe(
        Schema.decodeTo(
          Schema.String,
          SchemaTransformation.transform<string, string>({
            decode: value => value,
            encode: () => {
              throw new Error('invalid label');
            },
          }),
        ),
      ),
    }),
  },
});
const query = makeQueryDbVersion({ models: { folder } });
const models = { folder: { model: folder, fields: ['label'] } } as const;
const projected = makeProjectedReadModels(models);
const actor = {
  db: query,
  capturedSelections: captureSelections(query, {
    folder: query.findMany(folder),
  }),
};

it.effect.each([{ source: 'Actor' }, { source: 'owner' }])(
  'returns a program failure when $source query predicate encoding throws',
  ({ source }) =>
    Effect.gen(function* () {
      const db = yield* openHarnessDb(query.config);
      const exit = yield* makeTx('queryFolders')(function* (tx) {
        const reader =
          source === 'Actor'
            ? makeActorContractReadDb({
                db: tx,
                models,
                identity: {},
                actor,
              })
            : makeContractReadDb({ db: tx, models: { folder } });
        const contract = scopeContractReadDb(reader, projected);
        return yield* runAuthoredCallback({
          code: 'contract-program-failed',
          program: contract.findMany(folder, {
            where: { label: { eq: 'unencodable' } },
          }),
        });
      })(db).pipe(Effect.exit);

      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: {
          code: 'contract-program-failed',
          cause: expect.stringContaining('invalid label'),
        },
      });
    }),
);
