import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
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
  models: { agentReservation: agentReservationV1 },
  authentication: {
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ aggregateId, credentials }) => {
      if (credentials.userId === 'refused') {
        return Effect.fail(
          makeZerospinError('fixture-aggregate-authentication-refused'),
        );
      }
      return Effect.succeed({
        aggregateId:
          credentials.userId === 'mismatched' ? 'acc_different' : aggregateId,
        ...credentials,
      });
    },
  },
  authorize: ({ sessionName }) =>
    sessionName === 'refused'
      ? Effect.fail(
          makeZerospinError('fixture-aggregate-authorization-refused'),
        )
      : Effect.void,
  selections: {},
  contracts: {},
});
