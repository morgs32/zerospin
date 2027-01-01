import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import * as Effect from 'effect/Effect';

import { probe } from '../../aggregate-adapter-failures/probeV1.ts';
import { changeAggregateReservationV1 } from '../contracts/aggregate/changeAggregateReservationV1.ts';
import { expireScheduledReservationV1 } from '../contracts/aggregate/expireScheduledReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';
import { receivedCommandV1 } from '../models/receivedCommandV1.ts';

export const agentAccountV1 = makeAggregate({
  definition: { name: 'agent-account' },
  version: 1,
  models: {
    agentReservation: agentReservationV1,
    probe,
    receivedCommand: receivedCommandV1,
  },
  actors: {},

  contracts: {
    changeAggregateReservation: changeAggregateReservationV1,
  },
  external: {},
  scheduledContracts: {
    expireScheduledReservation: expireScheduledReservationV1,
  },
  onEvaluatedCommand: () => Effect.void,
});
