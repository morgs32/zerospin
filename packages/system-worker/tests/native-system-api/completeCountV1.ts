import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const completeCountV1 = makeContract({
  definition: defineAggregateContract('completeCount'),
  version: 1,
  payload: { count: primitives.integer() },
});
