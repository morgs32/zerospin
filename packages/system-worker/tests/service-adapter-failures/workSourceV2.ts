import { makeService } from '@zerospin/core/service/make/makeService';

import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { workSystemV2 } from './workSystemV2.ts';

export const workSourceV2 = makeService({
  definition: reservationService,
  version: 2,
  models: { reservation: reservationV1 },
  actors: { system: workSystemV2 },
  contracts: { recordReservationObservation },
  external: { recordReservationWork: recordReservationWorkV1 },
});
