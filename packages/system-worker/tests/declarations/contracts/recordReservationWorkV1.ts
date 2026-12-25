import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { recordReservationObservationV1 } from './recordReservationObservationV1.ts';
import { recordReservationWorkDefinitionV1 } from './recordReservationWorkDefinitionV1.ts';

export const recordReservationWorkRequests: string[] = [];
export const recordReservationWorkFailures = new Set<string>();

export const resetRecordReservationWork = () => {
  recordReservationWorkRequests.length = 0;
  recordReservationWorkFailures.clear();
};

export const recordReservationWorkV1 = makeExternalContract({
  definition: recordReservationWorkDefinitionV1,
  request: ({ payload }) =>
    Effect.suspend(() => {
      recordReservationWorkRequests.push(payload.reservationId);
      return recordReservationWorkFailures.has(payload.reservationId)
        ? Effect.fail(
            makeZerospinError({
              code: 'external-request-failed',
              message: 'Reservation provider refused the request',
            }),
          )
        : Effect.succeed(null);
    }),
  onSuccess: {
    contract: recordReservationObservationV1,
    payload: ({ payload }) => ({
      ...payload,
      observation: 'Success' as const,
    }),
  },
  onFailure: {
    contract: recordReservationObservationV1,
    payload: ({ payload }) => ({
      ...payload,
      observation: 'Failure' as const,
    }),
  },
});
