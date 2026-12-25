import { upgradeService } from '@zerospin/core/service/make/makeService';

import { recordReservationObservationV1 } from '../declarations/contracts/recordReservationObservationV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';

import { agentReservationsSystemActorV2 } from './agentReservationsSystemActorV2.ts';

export const agentReservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: agentReservationsV1,
  models: {
    reservation: reservationV1,
  },
  actors: {
    system: agentReservationsSystemActorV2,
    operator: operatorV1,
  },

  external: { recordReservationWork: recordReservationWorkV1 },
  contracts: {
    recordReservationObservation: recordReservationObservationV1,
  },
});
