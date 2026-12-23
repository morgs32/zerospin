import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { recordReservationObservation } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';
import { reservationWorkV1 } from '../declarations/services/reservationWorkV1.ts';

import { operatorV1 } from './operatorV1.ts';

export const reservationsV1 = makeServiceRelease(reservationService, {
  version: 1,
  models: { reservation: reservationV1 },
  actors: { operator: operatorV1 },
  system: reservationWorkV1.system,
  external: reservationWorkV1.external,
  contracts: { recordReservationObservation },
  extensions: reservationWorkV1.extensions,
});
