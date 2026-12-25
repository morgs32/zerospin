import { makeService } from '@zerospin/core/service/make/makeService';

import { recordReservationObservationV1 } from '../declarations/contracts/recordReservationObservationV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { workSystemV2 } from './workSystemV2.ts';

export const workSourceV2 = makeService({
  definition: reservationService,
  version: 2,
  models: { reservation: reservationV1 },
  actors: { system: workSystemV2 },
  contracts: { recordReservationObservation: recordReservationObservationV1 },
  external: { recordReservationWork: recordReservationWorkV1 },
});
