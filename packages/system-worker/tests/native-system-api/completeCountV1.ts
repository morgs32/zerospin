import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';

export const completeCountV1 = makeAggregateContractRelease(
  defineAggregateContract('completeCount'),
  { version: 1, payload: { count: primitives.integer() } },
);
