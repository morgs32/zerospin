import { makeService } from '@zerospin/core/service/make/makeService';

import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';
import { reservationWorkV1 } from '../declarations/services/reservationWorkV1.ts';

import { bookingClerkV1 } from './bookingClerkV1.ts';
import { operatorV1 } from './operatorV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },
  actors: { bookingClerk: bookingClerkV1, operator: operatorV1 },
  contracts: {
    performReservationWork: operatorV1.contracts.performReservationWork,
  },

  external: reservationWorkV1.external,
  extensions: reservationWorkV1.extensions,
});
