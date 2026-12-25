import { upgradeService } from '@zerospin/core/service/make/makeService';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';

export const agentReservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: agentReservationsV1,
  models: {
    reservation: reservationV1,
  },
  actors: { operator: operatorV1 },
  system: {
    performReservationWork: performReservationWorkV1,
  },
  external: { recordReservationWork: recordReservationWorkV1 },
  contracts: {
    recordReservationObservation,
  },
});
