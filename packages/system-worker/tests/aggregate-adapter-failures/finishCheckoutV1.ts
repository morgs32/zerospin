import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

export function makeFinishCheckout() {
  return makeContract({
    definition: defineAggregateContract('finishCheckout'),
    version: 1,
    payload: {},
    program: () => Effect.void,
  });
}
