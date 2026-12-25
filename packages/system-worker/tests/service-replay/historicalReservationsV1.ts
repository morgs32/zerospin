import { makeService } from '@zerospin/core/service/make/makeService';

import { recordReservationObservationV1 } from '../declarations/contracts/recordReservationObservationV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { employeeV1 } from './employeeV1.ts';
import { historicalReservationsSystemActorV1 } from './historicalReservationsSystemActorV1.ts';

export const historicalReservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },

  actors: {
    employee: employeeV1,
    system: historicalReservationsSystemActorV1,
    operator: operatorV1,
  },
  external: { recordReservationWork: recordReservationWorkV1 },
  contracts: { recordReservationObservation: recordReservationObservationV1 },
});
