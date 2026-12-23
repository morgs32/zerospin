import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { createReservationV3 } from './createReservationV3.ts';
import { observeExtensionInput } from './reservationsV2.ts';

export const extendedReservationsV2 = makeServiceRelease(reservationService, {
  version: 2,
  models: { reservation: reservationV1 },
  system: { createReservation: createReservationV3 },
  extensions: {
    createReservation: makeServiceContractExtension(createReservationV3, {
      models: {},
      operations: {},
      program: input => Effect.sync(() => observeExtensionInput(input)),
    }),
  },
});
