import { makeService } from '@zerospin/core/service/make/makeService';

import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { historicalReservationsSystemActorV1 } from './historicalReservationsSystemActorV1.ts';
import { requiresClaimsV1 } from './requiresClaimsV1.ts';

export const historicalReservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },

  actors: {
    system: historicalReservationsSystemActorV1,
    operator: operatorV1,
  },
  external: { recordReservationWork: recordReservationWorkV1 },
  contracts: { recordReservationObservation, requiresClaims: requiresClaimsV1 },
});
