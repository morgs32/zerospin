import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { upgradeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

import { reservationNoteV1 } from './reservationNoteV1.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  models: { agentReservation: null },
  actors: { auditor: null },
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
