import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { reserveBatch } from '../../../../packages/system-worker/tests/aggregate-time/reserveBatchV1.ts';
import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { authentication } from './authentication.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });

export const accountMemberV1 = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db,
  selections: { reservation: db.findMany(reservationV1) },
  authentication,
  contracts: { reserveBatch },
});
