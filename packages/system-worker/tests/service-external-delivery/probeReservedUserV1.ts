import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';

import { requestExternalProbe } from './externalProbeControls.ts';
import { finishReservedProbeV1 } from './finishReservedProbeV1.ts';
import { probeReservedUserDefinitionV1 } from './probeReservedUserDefinitionV1.ts';

export const probeReservedUserV1 = makeExternalContract({
  definition: probeReservedUserDefinitionV1,
  request: ({ payload }) =>
    requestExternalProbe(1, {
      reservationId: payload.reservationId,
      mode: 'success',
    }).pipe(Effect.as(41)),
  continuation: finishReservedProbeV1,
});
