import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { observeTimeV1 } from './observeTimeV1.ts';
import { reserveBatch } from './reserveBatchV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const accountSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    reservation: db.findMany(db.models.reservation),
  },
  contracts: { reserveBatch, observeTime: observeTimeV1 },
});
