import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { auditorV1 } from '../declarations/serviceActors/auditorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { reservationNoteV1 } from './reservationNoteV1.ts';

export const reservationsV1 = makeServiceRelease(reservationService, {
  version: 1,
  models: {
    reservation: reservationV1,
    reservationNote: reservationNoteV1,
    agentReservation: agentReservationV1,
  },
  actors: { auditor: auditorV1 },
  system: { createReservation: createReservationV1 },
  external: {},
});
