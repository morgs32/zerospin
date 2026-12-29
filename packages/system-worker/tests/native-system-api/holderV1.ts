import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeIdSchema } from '@zerospin/core/models/make/makeIdSchema';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

const isReservationId = Schema.is(makeIdSchema(agentReservationV1));
const accountQueries = makeQueryDbVersion({
  models: { agentReservation: agentReservationV1 },
});

export const holderV1 = makeActor({
  definition: defineAggregateActor({ name: 'holder' }),
  version: 1,
  db: accountQueries,
  exposedModels: { agentReservation: agentReservationV1 },
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: credentials, claims: {} }),
  },
  authorize: props =>
    Effect.gen(function* () {
      const {
        db,
        identity: { userId },
      } = props;
      if (!isReservationId(userId)) return yield* new ActorAccessDenied();
      const reservation = yield* db.findFirst(agentReservationV1, {
        where: { id: { eq: userId } },
      });
      if (!reservation) return yield* new ActorAccessDenied();
    }),
  selections: {
    agentReservation: accountQueries.findMany(agentReservationV1),
  },
  contracts: {},
});
