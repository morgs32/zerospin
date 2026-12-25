import { makeService } from '@zerospin/core/service/make/makeService';

import { expireServiceReservationV1 } from '../contracts/service/expireServiceReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

import { agentReservationsSystemActorV1 } from './agentReservationsSystemActorV1.ts';

export const agentReservationsV1 = makeService({
  definition: { name: 'agent-reservations' },
  version: 1,
  models: { agentReservation: agentReservationV1 },
  actors: {
    system: agentReservationsSystemActorV1,
  },

  contracts: { expireServiceReservation: expireServiceReservationV1 },
  external: {},
});
