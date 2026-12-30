import { makeService } from '@zerospin/core/service/make/makeService';

import { clockObservationV1 } from '../command-evaluation-clock/clockObservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { createTimedReservationV1 } from './createTimedReservationV1.ts';
import { observeTimeV1 } from './observeTimeV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { clockObservation: clockObservationV1, reservation: reservationV1 },
  contracts: {
    createTimedReservation: createTimedReservationV1,
    observeTime: observeTimeV1,
  },

  external: {},
});
