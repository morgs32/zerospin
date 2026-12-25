import { makeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { confirmReservation } from './confirmReservationV1.ts';

export const reservationsV2 = makeService({
  definition: reservationService,
  version: 2,
  models: { reservation: reservationV1 },
  actors: {},
  system: { createReservation: createReservationV1, confirmReservation },
  external: {},
});
