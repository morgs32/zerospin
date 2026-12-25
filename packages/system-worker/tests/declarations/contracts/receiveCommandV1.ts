import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

export const receiveCommandV1 = makeContract({
  definition: defineAggregateContract('receiveCommand'),
  version: 1,
  payload: {},
  program: () => Effect.void,
});
