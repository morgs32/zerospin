import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Schema from 'effect/Schema';

import { requestAggregateExternalProbe } from './aggregateExternalProbeControls.ts';
import { probeAggregateReservationWorkDefinitionV2 } from './probeAggregateReservationWorkDefinitionV2.ts';
import { recordVersionedAggregateProbeV1 } from './recordVersionedAggregateProbeV1.ts';

export const probeAggregateReservationWorkV2 = makeExternalContract({
  definition: probeAggregateReservationWorkDefinitionV2,
  request: ({ aggregateId, payload }) =>
    requestAggregateExternalProbe(2, aggregateId, payload),
  onSuccess: {
    contract: recordVersionedAggregateProbeV1,
    payload: ({ payload, response }) => {
      const observation = Schema.decodeUnknownSync(
        Schema.Struct({ providerVersion: Schema.Number }),
      )(response);
      return {
        reservationId: payload.reservationId,
        observation: `provider ${observation.providerVersion}`,
      };
    },
  },
  onFailure: {
    contract: recordVersionedAggregateProbeV1,
    payload: ({ payload, failure }) => ({
      reservationId: payload.reservationId,
      observation: failure.code,
    }),
  },
});
