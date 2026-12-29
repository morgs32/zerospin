import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { receiveCommandV1 } from '../contracts/receiveCommandV1.ts';

const accountQueries = makeQueryDbVersion({ models: {} });

export const viewerV1 = makeActor({
  definition: defineAggregateActor({ name: 'viewer' }),
  version: 1,
  db: accountQueries,
  exposedModels: {},
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: credentials, claims: {} }),
  },
  selections: {},
  contracts: { receiveCommand: receiveCommandV1 },
});
