import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

export const receiveCommandV1 = makeContract({
  definition: defineAggregateContract('receiveCommand'),
  version: 1,
  payload: {},
});
