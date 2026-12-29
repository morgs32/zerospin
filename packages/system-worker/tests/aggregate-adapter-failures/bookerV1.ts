import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { reserveV1 } from './reserveV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const bookerV1 = makeActor({
  definition: defineAggregateActor({ name: 'booker' }),
  version: 1,
  db,
  authentication: viewerV1.authentication,
  exposedModels: { reservation: reservationV1 },
  session: {},
  selections: { reservation: db.findMany(reservationV1) },
  contracts: { reserve: reserveV1 },
});
