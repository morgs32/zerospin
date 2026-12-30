import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import { Effect, Schema } from 'effect';

import { readCommandIdV1 } from './readCommandIdV1.ts';

export const readerV1 = makeActor({
  definition: defineServiceActor({ name: 'reader' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  exposedModels: {},
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.String,
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: { userId: credentials }, claims: {} }),
  },
  contracts: { readCommandId: readCommandIdV1 },
});
