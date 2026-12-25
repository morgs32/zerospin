import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { extendedReservationsSystemActorV1 } from './extendedReservationsSystemActorV1.ts';

export const extendedReservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },
  actors: {
    system: extendedReservationsSystemActorV1,
  },
  extensions: {
    createReservation: makeServiceContractExtension(createReservationV1, {
      models: {},
      operations: {},
      program: () => Effect.void,
    }),
  },
});
