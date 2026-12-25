import { makeService } from '@zerospin/core/service/make/makeService';

import { recordReservationObservationV1 } from '../contracts/recordReservationObservationV1.ts';
import { recordReservationWorkV1 } from '../contracts/recordReservationWorkV1.ts';
import { observeReservationExpiryV1 } from '../contracts/service/observeReservationExpiryV1.ts';
import { reservationV1 } from '../models/reservationV1.ts';
import { auditorV1 } from '../serviceActors/auditorV1.ts';
import { operatorV1 } from '../serviceActors/operatorV1.ts';

import { reservationService } from './reservationService.ts';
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

  contracts: {
    recordReservationObservation: recordReservationObservationV1,
    observeReservationExpiry: observeReservationExpiryV1,
  },
  external: { recordReservationWork: recordReservationWorkV1 },
});
