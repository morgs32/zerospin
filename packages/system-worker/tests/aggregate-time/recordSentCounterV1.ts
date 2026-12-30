import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { counter } from './counterV1.ts';
import { external } from './sendCounterDefinitionV1.ts';

export const recordSentCounter = makeContinuation({
  definition: defineAggregateContract('recordSentCounter'),
  version: 1,
  continues: external,
  models: { counter: { model: counter, fields: ['value'] } },
  operations: { update: counter.operations.update },
  program: Effect.fn(function* ({ db, payload, outcome, operations }) {
    const row = yield* db.findFirst(counter, {
      where: { id: { eq: payload.id } },
    });
    if (!row) return;
    yield* operations.update({
      resourceId: row.id,
      attributes: { value: row.value + (outcome._tag === 'Success' ? 1 : -1) },
    });
  }),
});
