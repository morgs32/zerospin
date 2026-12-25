import { makeService } from '@zerospin/core/service/make/makeService';

import { expireServiceReservationV1 } from '../declarations/contracts/service/expireServiceReservationV1.ts';
import { observeReservationExpiryV1 } from '../declarations/contracts/service/observeReservationExpiryV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { reservationsWithUnscheduledExpirySystemActorV1 } from './reservationsWithUnscheduledExpirySystemActorV1.ts';

export const reservationsWithUnscheduledExpiryV1 = makeService({
  definition: { name: 'agent-reservations' },
  version: 1,
  models: {
    agentReservation: agentReservationV1,
    reservation: reservationV1,
  },
  actors: {
    system: reservationsWithUnscheduledExpirySystemActorV1,
  },

  contracts: {
    expireServiceReservation: expireServiceReservationV1,
    observeReservationExpiry: observeReservationExpiryV1,
  },
});
