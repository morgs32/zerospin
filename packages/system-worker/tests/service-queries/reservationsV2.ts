import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { reservationNoteV1 } from './reservationNoteV1.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = makeServiceRelease(reservationService, {
  version: 2,
  rebuildFrom: reservationsV1,
  models: { reservation: reservationV1, reservationNote: reservationNoteV1 },
  system: { createReservation: createReservationV1 },
  extensions: {
    createReservation: makeServiceContractExtension(createReservationV1, {
      models: {},
      operations: { addNote: reservationNoteV1.operations.create },
      program: ({ payload, operations }) =>
        operations.addNote({
          resourceId: `rnt_${payload.reservationId}`,
          attributes: { reservationId: payload.reservationId },
        }),
    }),
  },
});
