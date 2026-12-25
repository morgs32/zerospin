import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
const identity = makeIdentity({ userId: primitives.text() });
const recordAuthor = makeContract({
  definition: defineServiceContract('recordAuthor'),
  version: 1,
  payload: { authorId: identity.userId },
  program: () => Effect.void,
});
export const auditV1 = makeService({
  definition: { name: 'audit' },
  version: 1,
  models: {},
  actors: {
    author: makeActor({
      definition: defineServiceActor({ name: 'author' }),
      version: 1,
      db: makeQueryDbVersion({ models: {} }),
      selections: {},
      authentication: {
        identity,
        credentialsSchema: Schema.Struct({ token: Schema.String }),
        authenticate: () =>
          Effect.succeed({ identity: { userId: 'one' }, claims: {} }),
      },
      contracts: { recordAuthor },
      session: { exposedModels: {} },
    }),
  },
});
