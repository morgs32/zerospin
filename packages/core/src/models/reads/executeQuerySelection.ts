import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IDb } from '../../drizzle/types.ts';
import {
  prepareReadQuery,
  type ReadDescription,
} from '../make/makeQueryDbVersion.ts';
import type { IModelDeclarations } from '../selectionModels.ts';

import { compileReadQuery } from './compileReadQuery.ts';
import { ReadQueryResultSchema } from './ReadQuerySchema.ts';

/** Execute an authored typed selection against its exact owner's current models. */
export const executeQuerySelection = Effect.fn('executeQuerySelection')(
  function* <A>(
    props: IModelDeclarations & {
      db: IDb;
      selection: ReadDescription<A>;
    },
  ) {
    const { db, selection, ...declarations } = props;
    return yield* Effect.try({
      try: () => {
        const read = prepareReadQuery(selection);
        const { builtQuery, layout } = compileReadQuery({
          ...declarations,
          query: read.request,
        });
        if (!isEqual(read.layout, layout)) {
          throw new Error(
            'Owner read layout differs from the authored selection',
          );
        }
        const rows = Schema.decodeUnknownSync(
          ReadQueryResultSchema.fields.rows,
        )(
          db._.session
            .prepareQuery(builtQuery, 'arrays', false, 'values')
            .values(),
        );
        return read.mapRows(rows);
      },
      catch: error =>
        ensureZerospinError({
          code: 'query-selection-execution-failed',
          error,
        }),
    });
  },
);
