import type { IDb } from '@zerospin/core/drizzle/types';
import type { compileReadQuery } from '@zerospin/core/models/reads/compileReadQuery';
import { ReadQueryResultSchema } from '@zerospin/core/models/reads/ReadQuerySchema';
import { ensureZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

// Only the committed materialization read needs the execution permit.
export const executeAggregateQuery = makeFn(
  'AggregateVersionRepo.executeAggregateQuery',
)(function* (props: {
  db: IDb;
  query: ReturnType<typeof compileReadQuery>;
  execution: Semaphore.Semaphore;
}) {
  const { db, query, execution } = props;
  return yield* execution.withPermits(1)(
    Effect.try({
      try: () => {
        const { builtQuery, compilerVersion, layout } = query;
        const rows = Schema.decodeUnknownSync(
          ReadQueryResultSchema.fields.rows,
        )(
          db._.session
            .prepareQuery(builtQuery, 'arrays', false, 'values')
            .values(),
        );
        return { rows, compilerVersion, layout };
      },
      catch: error =>
        ensureZerospinError({
          code: 'aggregate-query-execution-failed',
          error,
        }),
    }),
  );
});
