import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  ExternalProbe,
  requestExternalProbe,
} from '../../../../../tests/support/controlledExternalProbe.ts';

import { completeReservationProbe } from './completeReservationProbeV1.ts';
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
    if (userId === null) {
      return Schema.decodeUnknownSync(
        probeReservationWorkDefinitionV1.response,
      )(response);
    }
    const result = yield* serviceApis.users.findUsername({
      userId,
      aggregateId: reservationId,
    });
    if (result._tag === 'Failure') {
      return yield* ensureZerospinError({
        code: 'service-api-read-failed',
        error: result.failure,
      });
    }
    return result.success;
  }),
  continuation: completeReservationProbe,
});
