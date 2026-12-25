import { makeService } from '@zerospin/core/service/make/makeService';

import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { employeeV3 } from './employeeV3.ts';
import { historicalReservationsSystemActorV2 } from './historicalReservationsSystemActorV2.ts';

export const historicalReservationsV2 = makeService({
  definition: reservationService,
  version: 2,
  models: { reservation: reservationV1 },
  actors: {
    employee: employeeV3,
    system: historicalReservationsSystemActorV2,
  },
});
