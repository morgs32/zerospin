import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';

import { requestAggregateExternalProbe } from './aggregateExternalProbeControls.ts';
import { probeAggregateReservationWorkDefinitionV2 } from './probeAggregateReservationWorkDefinitionV2.ts';
import { recordVersionedAggregateProbeV1 } from './recordVersionedAggregateProbeV1.ts';

export const probeAggregateReservationWorkV2 = makeExternalContract({
  definition: probeAggregateReservationWorkDefinitionV2,
  request: ({ aggregateId, payload }) =>
    requestAggregateExternalProbe(aggregateId, payload).pipe(
      Effect.as({ providerVersion: 2, reservationId: payload.reservationId }),
    ),
  continuation: recordVersionedAggregateProbeV1,
});
