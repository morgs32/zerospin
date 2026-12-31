import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { orderV1 } from './orderV1.ts';

export const aggregateFinishV1 = makeContinuation({
  definition: defineAggregateContract('finish'),
  version: 1,
  continues: orderV1,
  models: {},
  operations: {},
  program: () => Effect.void,
});
