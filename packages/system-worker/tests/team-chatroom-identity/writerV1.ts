import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { postV1 } from './contracts/postV1.ts';
import { chatIdentity } from './identities.ts';
import { messageV1 } from './models/messageV1.ts';

const db = makeQueryDbVersion({ models: { message: messageV1 } });
export const writerV1 = makeActor({
  definition: defineAggregateActor({ name: 'writer' }),
  version: 1,
  db,
  authentication: {
    identity: chatIdentity,
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: credentials, claims: {} }),
  },
  exposedModels: { message: messageV1 },
  session: {},
  selections: { message: db.findMany(messageV1) },
  contracts: { post: postV1 },
});
