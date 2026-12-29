import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authorIdentity } from './authorIdentity.ts';
import { recordAuthorV1 } from './recordAuthorV1.ts';

export const authorV1 = makeActor({
  definition: defineServiceActor({ name: 'author' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  authentication: {
    identity: authorIdentity,
    credentialsSchema: Schema.Struct({ token: Schema.String }),
    authenticate: () =>
      Effect.succeed({ identity: { userId: 'one' }, claims: {} }),
  },
  contracts: { recordAuthor: recordAuthorV1 },
  exposedModels: {},
  session: {},
});
