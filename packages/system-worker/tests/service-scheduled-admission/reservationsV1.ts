import { makeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { reminderV1 } from './reminderV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },
  actors: { reminder: reminderV1 },
  contracts: { createReservation: createReservationV1 },
});
