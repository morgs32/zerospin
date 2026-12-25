import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { completeReservationProbeV2 } from './completeReservationProbeV2.ts';
import {
  ExternalProbe,
  requestExternalProbe,
} from './externalProbeControls.ts';
import { probeReservationWorkDefinitionV2 } from './probeReservationWorkDefinitionV2.ts';
import { recordPinnedProbe } from './recordPinnedProbeV1.ts';

export const probeReservationWorkV2 = makeExternalContract({
  definition: probeReservationWorkDefinitionV2,
  request: Effect.fn(function* (props: {
    payload: IInferCommandPayload<
      typeof probeReservationWorkDefinitionV2.payload
    >;
  }) {
    const { payload } = props;
    const { version } = yield* ExternalProbe;
    return yield* requestExternalProbe(version, payload);
  }),
  onSuccess: {
    contract: completeReservationProbeV2,
    payload: ({ payload, response }) => {
      const { providerVersion } = Schema.decodeUnknownSync(
        Schema.Struct({ providerVersion: Schema.Number }),
      )(response);
      return {
        reservationId: payload.reservationId,
        observation: `provider ${providerVersion}`,
        providerVersion,
      };
    },
  },
  onFailure: {
    contract: recordPinnedProbe,
    payload: ({ payload }) => ({
      reservationId: payload.reservationId,
      ...(payload.reservationId === 'rsv_pinned_mapping_failure'
        ? { unexpected: true }
        : {}),
    }),
  },
});
