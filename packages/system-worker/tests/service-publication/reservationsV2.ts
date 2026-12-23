import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { createReservationV2 } from './createReservationV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = makeServiceRelease(reservationService, {
  version: 2,
  branchFrom: reservationsV1,
  models: { reservation: reservationV1 },
  system: { createReservation: createReservationV2 },
});
