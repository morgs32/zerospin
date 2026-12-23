import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import type { IContractExtensionIdentity } from '@zerospin/core/contracts/types';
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
import { reservationSlotV1 } from '../declarations/models/reservationSlotV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { operatorV1 } from './operatorV1.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const extensionInputs: unknown[] = [];
export function observeExtensionInput(
  input: IContractExtensionIdentity & { payload: unknown },
) {
  const { commandId, kind, payload } = input;
  extensionInputs.push({
    commandId,
    kind,
    payload,
    hasNestedCommand: 'command' in input,
  });
}

export const reservationsV2 = makeServiceRelease(reservationService, {
  version: 2,
  rebuildFrom: reservationsV1,
  models: { reservation: reservationV1, reservationSlot: reservationSlotV1 },
  actors: { operator: operatorV1 },
  extensions: {
    performReservationWork: makeServiceContractExtension(
      performReservationWorkV1,
      {
        models: {},
        operations: {
          claim: reservationSlotV1.operations.create,
          update: reservationV1.operations.update,
          record: recordReservationWorkDefinitionV1.externalOperation,
        },
        program: Effect.fn(function* (input) {
          const { operations, payload } = input;
          observeExtensionInput(input);
          yield* operations.record({
            payload: { reservationId: payload.reservationId },
          });
          yield* operations.update({
            resourceId: payload.reservationId,
            attributes: { expiresAt: payload.expiresAt + 20 },
          });
          if (payload.mode === 'externalExtension') {
            yield* operations.claim({
              resourceId: `slt_${payload.reservationId}`,
              attributes: { expiresAt: payload.expiresAt },
            });
          }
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
      extensionInputs,
    });
  }
}
