import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { changeAggregateReservationV1 } from '../contracts/aggregate/changeAggregateReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

const db = makeQueryDbVersion({
  models: { agentReservation: agentReservationV1 },
});
export const agentAccountSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    agentReservation: db.findMany(db.models.agentReservation),
  },
  contracts: {
    changeAggregateReservation: changeAggregateReservationV1,
  },
});
