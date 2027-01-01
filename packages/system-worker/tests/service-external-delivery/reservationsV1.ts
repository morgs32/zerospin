import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { recordReservationWorkDefinitionV1 } from '../declarations/contracts/recordReservationWorkDefinitionV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { dispatchReservationProbeExtensionV1 } from './dispatchReservationProbeExtensionV1.ts';
import { dispatchReservationProbeV1 } from './dispatchReservationProbeV1.ts';
import { externalProbeLayer } from './externalProbeControls.ts';
import { failingProbeDefinition } from './failingProbeDefinitionV1.ts';
import { failingProbeV1 } from './failingProbeV1.ts';
import { probeReservationWorkDefinitionV1 } from './probeReservationWorkDefinitionV1.ts';
import { probeReservationWorkV1 } from './probeReservationWorkV1.ts';
import { probeReservedUserV1 } from './probeReservedUserV1.ts';
import { requestReservationUsernameV1 } from './requestReservationUsernameV1.ts';
import { reservationSettlementV1 } from './reservationSettlementV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  layer: externalProbeLayer(1),
  models: {
    reservation: reservationV1,
    reservationSettlement: reservationSettlementV1,
  },
  actors: {
    operator: operatorV1,
  },

  contracts: {
    createReservation: createReservationV1,
    dispatchReservationProbe: dispatchReservationProbeV1,
    performReservationWork: performReservationWorkV1,
    requestReservationUsername: requestReservationUsernameV1,
  },
  extensions: {
    dispatchReservationProbe: dispatchReservationProbeExtensionV1,
    performReservationWork: makeServiceContractExtension(
      performReservationWorkV1,
      {
        models: {},
        operations: {
          record: recordReservationWorkDefinitionV1.externalOperation,
          probe: probeReservationWorkDefinitionV1.externalOperation,
          failingProbe: failingProbeDefinition.externalOperation,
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
          if (payload.reservationId === 'rsv_foreground') {
            yield* operations.failingProbe({
              payload: { reservationId: 'rsv_foreground_child' },
            });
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
  api: {
    readReservation: {
      input: Schema.Struct({
        id: Schema.TemplateLiteral(['rsv_', Schema.String]),
      }),
      execute: (db, { id }) =>
        db.findFirst(reservationV1, { where: { id: { eq: id } } }),
    },
  },
  external: {
    probeReservedUser: probeReservedUserV1,
    recordReservationWork: recordReservationWorkV1,
    probeReservationWork: probeReservationWorkV1,
    failingProbe: failingProbeV1,
  },
});
