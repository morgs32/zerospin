import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { counter } from './counterV1.ts';

export const createCounter = makeContract({
  definition: defineAggregateContract('createCounter'),
  version: 1,
  models: { counter: { model: counter, fields: ['value'] } },
  operations: { createCounter: counter.operations.create },
  failures: { refused: ContractError.schema({ code: 'extension-refused' }) },
  payload: {
    id: primitives.id({ abbreviation: 'ctr' }),
    fail: primitives.boolean(),
  },
  program: Effect.fn(function* ({ payload, operations }) {
    yield* operations.createCounter({
      resourceId: payload.id,
      attributes: { value: 1 },
    });
  }),
});
