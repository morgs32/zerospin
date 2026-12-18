import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

const accountQueries = makeQueryDbVersion({
  models: { agentReservation: agentReservationV1 },
});

export const holderV1 = makeAggregateActorRelease(
  { name: 'holder' },
  {
    version: 1,
    db: accountQueries,
    exposedModels: { agentReservation: agentReservationV1 },
    authentication: {
      credentialsSchema: Schema.Struct({ userId: Schema.String }),
      authenticate: ({ aggregateId, credentials }) =>
        Effect.succeed({ aggregateId, ...credentials }),
    },
    sessionAccess: ({ db }) =>
      db
        .findMany(agentReservationV1)
        .pipe(Effect.map(rows => rows.map(row => row.id))),
    selections: {
      agentReservation: accountQueries.findMany(agentReservationV1),
    },
    contracts: {},
  },
);
