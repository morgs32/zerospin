import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

export const dispatchReservationProbeV1 = makeContract({
  definition: defineServiceContract('dispatchReservationProbe'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  operations: {},
  program: () => Effect.void,
});
