import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

const accountQueries = makeQueryDbVersion({
  models: { agentReservation: agentReservationV1 },
});

export const viewerV1 = makeActor({
  definition: defineAggregateActor({ name: 'viewer' }),
  version: 1,
  db: accountQueries,
  exposedModels: { agentReservation: agentReservationV1 },
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ credentials }) => {
      if (credentials.userId === 'refused') {
        return Effect.fail(
          makeZerospinError('fixture-aggregate-authentication-refused'),
        );
      }
      if (credentials.userId === 'mismatched') {
        return Effect.fail(makeZerospinError('identity-aggregate-id-mismatch'));
      }
      return Effect.succeed({ identity: credentials, claims: {} });
    },
  },
  authorize: ({ identity }) =>
    identity.userId === 'denied'
      ? Effect.fail(new ActorAccessDenied())
      : Effect.void,
  selections: { agentReservation: accountQueries.findMany(agentReservationV1) },
  contracts: {},
});
