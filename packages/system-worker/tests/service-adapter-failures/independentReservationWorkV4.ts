import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

// A matching name on a separate lineage cannot handle the v1 payload.
export const independentReservationWorkV4 = makeContract({
  definition: defineServiceContract('performReservationWork'),
  version: 4,
  payload: {},
  program: () => Effect.die('Unexpected reservation work'),
});
