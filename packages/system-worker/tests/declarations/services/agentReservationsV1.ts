import { makeService } from '@zerospin/core/service/make/makeService';

import { changeServiceReservationV1 } from '../contracts/service/changeServiceReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

export const agentReservationsV1 = makeService({
  definition: { name: 'agent-reservations' },
  version: 1,
  models: { agentReservation: agentReservationV1 },

  contracts: {
    changeServiceReservation: changeServiceReservationV1,
  },
  external: {},
});
