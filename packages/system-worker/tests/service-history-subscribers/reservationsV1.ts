import { makeService } from '@zerospin/core/service/make/makeService';

import { recordReservationObservationV1 } from '../declarations/contracts/recordReservationObservationV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { auditorV1 } from '../declarations/serviceActors/auditorV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { reservationsSystemActorV1 } from './reservationsSystemActorV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },
  actors: {
    system: reservationsSystemActorV1,
    operator: operatorV1,
    auditor: auditorV1,
  },

  contracts: { recordReservationObservation: recordReservationObservationV1 },
  external: { recordReservationWork: recordReservationWorkV1 },
});
