import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';

import { failingProbeDefinition } from './failingProbeDefinitionV1.ts';
import { recordFailedProbeV1 } from './recordFailedProbeV1.ts';
import { rejectProbeObservation } from './rejectProbeObservationV1.ts';

export const failingProbeV1 = makeExternalContract({
  definition: failingProbeDefinition,
  request: () => Effect.succeed('received'),
  onSuccess: {
    contract: rejectProbeObservation,
    payload: ({ payload }) => ({ reservationId: payload.reservationId }),
  },
  onFailure: {
    contract: recordFailedProbeV1,
    payload: ({ payload }) => ({ reservationId: payload.reservationId }),
  },
});
