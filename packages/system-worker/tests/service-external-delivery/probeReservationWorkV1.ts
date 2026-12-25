import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { completeReservationProbe } from './completeReservationProbeV1.ts';
import {
  ExternalProbe,
  externalProbePayloadBuilds,
  requestExternalProbe,
} from './externalProbeControls.ts';
import { probeReservationWorkDefinitionV1 } from './probeReservationWorkDefinitionV1.ts';
import { usersV1 } from './usersV1.ts';

export const probeReservationWorkV1 = makeExternalContract({
  definition: probeReservationWorkDefinitionV1,
  serviceApis: { users: { release: usersV1, methods: ['findUsername'] } },
  request: Effect.fn(function* ({ payload, serviceApis }) {
    const { version } = yield* ExternalProbe;
    const { reservationId, mode, userId } = payload;
    const response = yield* requestExternalProbe(version, {
      reservationId,
      mode,
    });
    if (userId === null) return response;
    return yield* serviceApis.users.findUsername({
      userId,
      aggregateId: reservationId,
    });
  }),
  onSuccess: {
    contract: completeReservationProbe,
    payload: ({ payload, response }) => {
      externalProbePayloadBuilds.push('success/' + payload.reservationId);
      if (payload.reservationId === 'rsv_mapper_failure') {
        throw new Error('Cannot map reservation probe result');
      }
      return {
        reservationId: payload.reservationId,
        observation:
          payload.userId === null
            ? 'completed'
            : Schema.decodeUnknownSync(Schema.String)(response),
      };
    },
  },
  onFailure: {
    contract: completeReservationProbe,
    payload: ({ payload, failure }) => {
      externalProbePayloadBuilds.push('failure/' + payload.reservationId);
      return {
        reservationId: payload.reservationId,
        observation: failure.code,
      };
    },
  },
});
