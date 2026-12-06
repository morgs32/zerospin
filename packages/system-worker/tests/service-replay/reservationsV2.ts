import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import * as Effect from 'effect/Effect';

import {
  performReservationWorkV1,
  reservationWorkEvaluations,
} from '../declarations/contracts/performReservationWorkV1.ts';
import { recordReservationWorkDefinitionV1 } from '../declarations/contracts/recordReservationWorkDefinitionV1.ts';
import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';
import { reservationWorkV1 } from '../declarations/services/reservationWorkV1.ts';

export const reservationWorkExtensionInputs: Array<{
  commandId: string;
  kind: 'actor' | 'agent' | 'system';
  hasNestedCommand: boolean;
  payload: unknown;
}> = [];

export const reservationsV2 = makeServiceRelease(reservationService, {
  version: 2,
  rebuildFrom: reservationWorkV1,
  models: { reservation: reservationV1 },
  actors: {},
  extensions: {
    performReservationWork: makeServiceContractExtension(
      performReservationWorkV1,
      {
        models: {},
        operations: {
          update: reservationV1.operations.update,
          record: recordReservationWorkDefinitionV1.externalOperation,
        },
        program: Effect.fn(function* (input) {
          const { commandId, kind, operations, payload } = input;
          reservationWorkExtensionInputs.push({
            commandId,
            kind,
            hasNestedCommand: 'command' in input,
            payload,
          });
          yield* operations.record({
            payload: { reservationId: payload.reservationId },
          });
          yield* operations.update({
            resourceId: payload.reservationId,
            attributes: { expiresAt: payload.expiresAt + 20 },
          });
        }),
      },
    ),
  },
  system: { performReservationWork: performReservationWorkV1 },
  contracts: { recordReservationObservation },
  external: { recordReservationWork: recordReservationWorkV1 },
});

export const replayEvaluationsPath = '/__workerd/service-replay-evaluations';

export function observeReplayFixture(request: Request): Response | undefined {
  if (new URL(request.url).pathname === replayEvaluationsPath) {
    return Response.json({
      evaluations: reservationWorkEvaluations,
      extensionInputs: reservationWorkExtensionInputs,
    });
  }
}
