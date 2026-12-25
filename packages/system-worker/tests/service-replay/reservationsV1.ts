import { makeService } from '@zerospin/core/service/make/makeService';

import { recordReservationObservationV1 } from '../declarations/contracts/recordReservationObservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';
import { reservationWorkV1 } from '../declarations/services/reservationWorkV1.ts';

import { operatorV1 } from './operatorV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },
  actors: { system: reservationWorkV1.actors.system, operator: operatorV1 },

  external: reservationWorkV1.external,
  contracts: { recordReservationObservation: recordReservationObservationV1 },
  extensions: reservationWorkV1.extensions,
});
