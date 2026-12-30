import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { authentication } from '../declarations/repositoryAuthentication.ts';

import { reserveBatch } from './reserveBatchV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const reservationManagerV1 = makeActor({
  definition: defineAggregateActor({ name: 'reservationManager' }),
  version: 1,
  db,
  authentication,
  accessSchema: Schema.Struct({ managerId: Schema.String }),
  authorize: ({ identity }) => Effect.succeed({ managerId: identity.userId }),
  selections: {
    reservation: db.findMany(db.models.reservation),
  },
  contracts: { reserveBatch },
});
