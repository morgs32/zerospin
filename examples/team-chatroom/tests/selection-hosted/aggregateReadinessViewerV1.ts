import { makeIdentity, makeQueryDbVersion, primitives } from '@zerospin/sdk';
import {
  ActorAccessDenied,
  defineAggregateActor,
  makeActor,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { exposed as profile } from '../selection/exposedProfileV1.ts';

const db = makeQueryDbVersion({ models: { profile } });

export const aggregateReadinessViewerV1 = makeActor({
  definition: defineAggregateActor({ name: 'readinessViewer' }),
  version: 1,
  db,
  exposedModels: { profile },
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({
      token: Schema.Literal('fixture-readiness-token'),
    }),
    authenticate: () =>
      Effect.succeed({ identity: { userId: 'fixture-reader' }, claims: {} }),
  },
  authorize: ({ identity }) =>
    identity.userId === 'fixture-reader'
      ? Effect.void
      : Effect.fail(new ActorAccessDenied()),
  selections: { profile: db.findMany(profile) },
  contracts: {},
});
