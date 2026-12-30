import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { requestAggregateExternalProbe } from './aggregateExternalProbeControls.ts';
import { probeAggregateReservationWorkDefinitionV1 } from './probeAggregateReservationWorkDefinitionV1.ts';
import { recordAggregateProbeV1 } from './recordAggregateProbeV1.ts';

export const probeAggregateReservationWorkV1 = makeExternalContract({
  definition: probeAggregateReservationWorkDefinitionV1,
  request: ({ aggregateId, payload }) =>
    requestAggregateExternalProbe(aggregateId, payload).pipe(
      Effect.andThen(
        payload.reservationId === 'rsv_unavailable'
          ? makeZerospinError('aggregate-probe-unavailable')
          : Effect.succeed(null),
      ),
    ),
  continuation: recordAggregateProbeV1,
});
