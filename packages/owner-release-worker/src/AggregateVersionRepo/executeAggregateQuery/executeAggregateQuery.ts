import type { IDb } from '@zerospin/core/drizzle/types';
import { compileReadQuery } from '@zerospin/core/models/reads/compileReadQuery';
import {
  ReadQueryResultSchema,
  type IReadQuery,
} from '@zerospin/core/models/reads/ReadQuerySchema';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import { ensureZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';

import type { AggregateVersionRepo } from '../AggregateVersionRepo.js';

/**
 * AggregateVersionRepo answers SystemApi reads from its current committed view.
 * Reading does not advance replay.
 *
 * 1. Resolve the executable release.
 * 2. Compile and read under the execution permit.
 */
export const executeAggregateQuery = makeFn(
  'AggregateVersionRepo.executeAggregateQuery',
)(function* (props: {
  db: IDb;
  key: AggregateVersionRepo['key'];
  query: IReadQuery;
  execution: Semaphore.Semaphore;
}) {
  const { db, key, query, execution } = props;

  // 1 — The retained Repo key selects the Aggregate release. The caller's model
  // descriptions cannot choose a different registry.
  const system = yield* System;
  const registry = yield* getByKeyOrThrow({
    record: system.aggregates,
    key: key.aggregateName,
    recordKind: 'aggregates',
  });
  const aggregateRelease = yield* getByKeyOrThrow({
    record: registry.releases,
    key: key.aggregateVersion,
    recordKind: 'listed versions',
  });

  // 2 — Compile against the owner tables and return positional rows with their
  // layout so the SDK can verify it before decoding.
  return yield* execution.withPermits(1)(
    Effect.try({
      try: () => {
        const { builtQuery, compilerVersion, layout } = compileReadQuery({
          models: aggregateRelease.models,
          query,
        });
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
