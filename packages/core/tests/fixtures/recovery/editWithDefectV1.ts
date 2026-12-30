import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import * as Effect from 'effect/Effect';

import { counterV1 } from './counter.ts';

export const cleanupDefect = new Error('Guard cleanup failed');
export const editWithDefectV1 = makeContract({
  definition: defineServiceContract('edit'),
  version: 1,
  payload: {},
  models: { counter: { model: counterV1, fields: [] } },
  failures: { rowNotFound: RowNotFound },
  operations: { update: counterV1.operations.update },
  guard: ({ db }) =>
    db.findFirstOrThrow(counterV1, { where: { id: 'cnt_second' } }).pipe(
      Effect.onError(() => Effect.die(cleanupDefect)),
      Effect.asVoid,
    ),
  program: ({ operations }) =>
    operations.update({
      resourceId: 'cnt_second',
      attributes: { amount: 2 },
    }),
});
