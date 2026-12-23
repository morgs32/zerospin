import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { makeIdSchema } from '@zerospin/core/models/make/makeIdSchema';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

const isReservationId = Schema.is(makeIdSchema(agentReservationV1));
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
    sessionAccess: {
      check: Effect.fn(function* (props) {
        const { db, userId } = props;
        if (!isReservationId(userId)) return yield* new SessionAccessDenied();
        const reservation = yield* db.findFirst(agentReservationV1, {
          where: { id: { eq: userId } },
        });
        if (!reservation) return yield* new SessionAccessDenied();
      }),
    },
    selections: {
      agentReservation: accountQueries.findMany(agentReservationV1),
    },
    contracts: {},
  },
);
