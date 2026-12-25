import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { recordReservationWorkDefinitionV1 } from '../declarations/contracts/recordReservationWorkDefinitionV1.ts';
import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { completeReservationProbe } from './completeReservationProbeV1.ts';
import { externalProbeLayer } from './externalProbeControls.ts';
import { failingProbeDefinition } from './failingProbeDefinitionV1.ts';
import { failingProbeV1 } from './failingProbeV1.ts';
import { probeReservationWorkDefinitionV1 } from './probeReservationWorkDefinitionV1.ts';
import { probeReservationWorkV1 } from './probeReservationWorkV1.ts';
import { recordFailedProbeV1 } from './recordFailedProbeV1.ts';
import { rejectProbeObservation } from './rejectProbeObservationV1.ts';
import { requestReservationUsernameV1 } from './requestReservationUsernameV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  layer: externalProbeLayer(1),
  models: { reservation: reservationV1 },
  actors: {
    operator: operatorV1,
  },
  system: {
    createReservation: createReservationV1,
    performReservationWork: performReservationWorkV1,
    requestReservationUsername: requestReservationUsernameV1,
  },
  extensions: {
    recordReservationObservation: makeServiceContractExtension(
      recordReservationObservation,
      {
        models: {},
        operations: {
          probe: failingProbeDefinition.externalOperation,
        },
        program: Effect.fn(function* ({ payload, operations }) {
          if (payload.reservationId === 'rsv_foreground') {
            yield* operations.probe({
              payload: { reservationId: 'rsv_foreground_child' },
            });
          }
        }),
      },
    ),
    performReservationWork: makeServiceContractExtension(
      performReservationWorkV1,
      {
        models: {},
        operations: {
          record: recordReservationWorkDefinitionV1.externalOperation,
          probe: probeReservationWorkDefinitionV1.externalOperation,
          update: reservationV1.operations.update,
        },
        program: Effect.fn(function* ({ operations, payload }) {
          if (payload.mode === 'noop') {
            const { reservationId } = payload;
            if (reservationId === 'rsv_conflict') {
              yield* operations.probe({
                payload: {
                  reservationId: 'rsv_sibling',
                  mode: 'held',
                  userId: null,
                },
              });
            }
            yield* operations.probe({
              payload: {
                reservationId,
                userId: null,
                mode:
                  reservationId === 'rsv_conflict'
                    ? 'held'
                    : reservationId === 'rsv_before_ack'
                      ? 'invalid-response'
                      : 'success',
              },
            });
            return;
          }
          if (payload.mode !== 'externalExtension') return;
          yield* operations.record({
            payload: { reservationId: payload.reservationId },
          });
          yield* operations.update({
            resourceId: payload.reservationId,
            attributes: { expiresAt: payload.expiresAt + 1 },
          });
        }),
      },
    ),
  },
  contracts: {
    recordReservationObservation,
    completeReservationProbe,
    recordFailedProbe: recordFailedProbeV1,
    rejectProbeObservation,
  },
  external: {
    recordReservationWork: recordReservationWorkV1,
    probeReservationWork: probeReservationWorkV1,
    failingProbe: failingProbeV1,
  },
});
