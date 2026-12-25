import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { recordReservationObservationV1 } from '../declarations/contracts/recordReservationObservationV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { capabilityViewerV1 } from '../declarations/serviceActors/capabilityViewerV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { reservationsSystemActorV1 } from './reservationsSystemActorV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },
  extensions: {
    createReservation: makeServiceContractExtension(createReservationV1, {
      models: {},
      operations: { update: reservationV1.operations.update },
      program: Effect.fn(function* ({ payload, operations }) {
        yield* operations.update({
          resourceId: payload.reservationId,
          attributes: { expiresAt: payload.expiresAt + 1 },
        });
      }),
    }),
  },
  actors: {
    system: reservationsSystemActorV1,
    capabilityViewer: capabilityViewerV1,
  },

  contracts: { recordReservationObservation: recordReservationObservationV1 },
  external: { recordReservationWork: recordReservationWorkV1 },
});
