import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { probe } from '../../aggregate-adapter-failures/probeV1.ts';
import { expireScheduledReservationV1 } from '../contracts/aggregate/expireScheduledReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

import { agentAccountSystemActorV1 } from './agentAccountSystemActorV1.ts';

export const agentAccountV1 = makeAggregate({
  definition: { name: 'agent-account' },
  version: 1,
  models: { agentReservation: agentReservationV1, probe },
  actors: {
    system: agentAccountSystemActorV1,
  },

  contracts: { expireScheduledReservation: expireScheduledReservationV1 },
  external: {},
});
