import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { recordReservationWorkDefinitionV1 } from './recordReservationWorkDefinitionV1.ts';

export const recordReservationObservationV1 = makeContract({
  definition: defineServiceContract('recordReservationObservation'),
  version: 1,
  payload: {
    ...recordReservationWorkDefinitionV1.payload,
    observation: primitives.enum({ values: ['Success', 'Failure'] }),
  },
  result: Schema.Literals(['Success', 'Failure']),
  program: ({ payload }) => Effect.succeed(payload.observation),
});
