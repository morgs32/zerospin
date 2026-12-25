import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Clock from 'effect/Clock';
import * as Schema from 'effect/Schema';

export const observeTimeV1 = makeContract({
  definition: defineAggregateContract('observeTime'),
  version: 1,
  payload: {},
  result: Schema.Number,
  program: () => Clock.currentTimeMillis,
});
