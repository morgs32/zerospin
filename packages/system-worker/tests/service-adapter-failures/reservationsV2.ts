import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';
import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { createReservationV2 } from './createReservationV2.ts';
import { operatorV2 } from './operatorV2.ts';
import { recordReservationObservationV2 } from './recordReservationObservationV2.ts';

export const reservationsV2 = makeServiceRelease(reservationService, {
  version: 2,
  rebuildFrom: reservationsV1,
  models: { reservation: reservationV1 },
  actors: { operator: operatorV2 },
  system: {
    createReservation: createReservationV2,
    recordReservationObservation: recordReservationObservationV2,
  },
});
