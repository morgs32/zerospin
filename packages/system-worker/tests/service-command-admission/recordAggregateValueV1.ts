import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';

export const recordAggregateValueV1 = makeAggregateContractRelease(
  defineAggregateContract('recordValue'),
  { version: 1, payload: { value: primitives.integer() } },
);
