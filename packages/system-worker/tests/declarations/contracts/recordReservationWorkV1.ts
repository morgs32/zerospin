import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { recordReservationWorkDefinitionV1 as recordReservationWorkDefinition } from './recordReservationWorkDefinitionV1.ts';

export const recordReservationWorkRequests: string[] = [];
export const recordReservationWorkFailures = new Set<string>();

export const resetRecordReservationWork = () => {
  recordReservationWorkRequests.length = 0;
  recordReservationWorkFailures.clear();
};

export const recordReservationObservation = makeContract({
  definition: defineServiceContract('recordReservationObservation'),
  version: 1,
  payload: {
    ...recordReservationWorkDefinition.payload,
    observation: primitives.enum({ values: ['Success', 'Failure'] }),
  },
  result: Schema.Literals(['Success', 'Failure']),
  program: ({ payload }) => Effect.succeed(payload.observation),
});

export const recordReservationWorkV1 = makeExternalContract({
  definition: recordReservationWorkDefinition,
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
    contract: recordReservationObservation,
    payload: ({ payload }) => ({
      ...payload,
      observation: 'Success' as const,
    }),
  },
  onFailure: {
    contract: recordReservationObservation,
    payload: ({ payload }) => ({
      ...payload,
      observation: 'Failure' as const,
    }),
  },
});
