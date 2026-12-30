import { makeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

export const workSourceV2 = makeService({
  definition: reservationService,
  version: 2,
  models: { reservation: reservationV1 },
  contracts: {
    createReservation: createReservationV1,
    performReservationWork: performReservationWorkV2,
  },
  external: { recordReservationWork: recordReservationWorkV1 },
});
