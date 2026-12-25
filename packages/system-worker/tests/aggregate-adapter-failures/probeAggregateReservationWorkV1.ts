import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { requestAggregateExternalProbe } from './aggregateExternalProbeControls.ts';
import { probeAggregateReservationWorkDefinitionV1 } from './probeAggregateReservationWorkDefinitionV1.ts';
import { recordAggregateProbeV1 } from './recordAggregateProbeV1.ts';
import { retryAggregateProbeV1 } from './retryAggregateProbeV1.ts';

export const probeAggregateReservationWorkV1 = makeExternalContract({
  definition: probeAggregateReservationWorkDefinitionV1,
  request: ({ aggregateId, payload }) =>
    payload.reservationId === 'rsv_unavailable'
      ? Effect.fail(makeZerospinError('aggregate-probe-unavailable'))
      : requestAggregateExternalProbe(1, aggregateId, payload),
  onSuccess: {
    contract: recordAggregateProbeV1,
    payload: ({ payload }) => {
      if (payload.reservationId === 'rsv_mapper_failure') {
        throw new Error('Aggregate probe continuation mapper failed');
      }
      return {
        reservationId: payload.reservationId,
        observation: 'completed',
      };
    },
  },
  onFailure: {
    contract: retryAggregateProbeV1,
    payload: () => ({ reservationId: 'rsv_alternate' as const }),
  },
});
