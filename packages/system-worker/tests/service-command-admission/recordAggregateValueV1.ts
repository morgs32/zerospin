import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const recordAggregateValueV1 = makeContract({
  definition: defineAggregateContract('recordValue'),
  version: 1,
  payload: { value: primitives.integer() },
});
