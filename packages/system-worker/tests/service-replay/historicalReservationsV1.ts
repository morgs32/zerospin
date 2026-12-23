import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { requiresClaimsV1 } from './requiresClaimsV1.ts';

export const historicalReservationsV1 = makeServiceRelease(reservationService, {
  version: 1,
  models: { reservation: reservationV1 },
  system: { createReservation: createReservationV1 },
  actors: { operator: operatorV1 },
  external: { recordReservationWork: recordReservationWorkV1 },
  contracts: { recordReservationObservation, requiresClaims: requiresClaimsV1 },
});
