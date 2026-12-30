import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  observationModels,
  observationOperations,
  recordClockObservation,
} from '../command-evaluation-clock/recordClockObservation.ts';

export const observeTimeV1 = makeContract({
  definition: defineAggregateContract('observeTime'),
  version: 1,
  payload: {},
  result: Schema.Number,
  models: observationModels,
  operations: observationOperations,
  program: ({ db, operations }) =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap(time => recordClockObservation({ db, operations, time })),
    ),
});
