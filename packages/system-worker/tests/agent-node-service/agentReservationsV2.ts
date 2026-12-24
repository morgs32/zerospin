import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { changeServiceReservationV1 } from '../declarations/contracts/service/changeServiceReservationV1.ts';
import { expireServiceReservationV1 } from '../declarations/contracts/service/expireServiceReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';

export const agentReservationsV2 = makeServiceRelease(
  { name: 'agent-reservations' },
  {
    version: 2,
    rebuildFrom: agentReservationsV1,
    models: {
      agentReservation: agentReservationV1,
      reservation: reservationV1,
    },
    actors: { operator: operatorV1 },
    system: {
      performReservationWork: performReservationWorkV1,
      changeServiceReservation: changeServiceReservationV1,
    },
    external: { recordReservationWork: recordReservationWorkV1 },
    contracts: {
      recordReservationObservation,
      expireServiceReservation: expireServiceReservationV1,
    },
  },
);
