import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { message, sendMessage } from './message.ts';

const db = makeQueryDbVersion({ models: { message } });
const teamMember = makeAggregateActorRelease(
  { name: 'teamMember' },
  {
    version: 1,
    db,
    exposedModels: db.models,
    selections: { message: db.query.message.findMany() },
    contracts: { sendMessage },
    authentication: {
      credentialsSchema: Schema.Struct({ username: Schema.String }),
      authenticate: Effect.fn('teamMember.authenticate')(function* ({
        credentials,
        aggregateId,
      }) {
        const userId = credentials.username.trim();
        if (!userId || !['red', 'green', 'blue'].includes(aggregateId)) {
          return yield* makeZerospinError('invalid-team-session');
        }
        return { userId, aggregateId };
      }),
    },
  },
);
export const teamV1 = makeAggregateRelease(defineAggregate({ name: 'team' }), {
  version: 1,
  models: { message },
  actors: { teamMember },
});
