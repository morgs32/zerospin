import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

export const extendedReservationsV1 = makeServiceRelease(reservationService, {
  version: 1,
  models: { reservation: reservationV1 },
  system: { createReservation: createReservationV1 },
  extensions: {
    createReservation: makeServiceContractExtension(createReservationV1, {
      models: {},
      operations: {},
      program: () => Effect.void,
    }),
  },
});
