import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { changeAggregateReservationV1 } from '../declarations/contracts/aggregate/changeAggregateReservationV1.ts';
import { expireAggregateReservationV1 } from '../declarations/contracts/aggregate/expireAggregateReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { requestCountV1 } from './requestCountV1.ts';

const db = makeQueryDbVersion({
  models: { agentReservation: agentReservationV1 },
});
export const accountSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    agentReservation: db.findMany(db.models.agentReservation),
  },
  contracts: {
    requestCount: requestCountV1,
    changeAggregateReservation: changeAggregateReservationV1,
    expireAggregateReservation: expireAggregateReservationV1,
  },
});
