import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { changeAggregateReservationV1 } from '../contracts/aggregate/changeAggregateReservationV1.ts';
import { expireScheduledReservationV1 } from '../contracts/aggregate/expireScheduledReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

export const agentAccountV1 = makeAggregateRelease(
  { name: 'agent-account' },
  {
    version: 1,
    models: { agentReservation: agentReservationV1 },
    actors: {},
    system: {
      changeAggregateReservation: changeAggregateReservationV1,
    },
    contracts: { expireScheduledReservation: expireScheduledReservationV1 },
    external: {},
  },
);
