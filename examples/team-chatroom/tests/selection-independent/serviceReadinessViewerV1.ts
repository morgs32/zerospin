import { makeIdentity, makeQueryDbVersion, primitives } from '@zerospin/sdk';
import {
  ActorAccessDenied,
  defineServiceActor,
  makeActor,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { profile } from '../selection/profileV1.ts';

import { exposedMembershipV1 } from './exposedMembershipV1.ts';

const models = { profile, membership: exposedMembershipV1 };
const db = makeQueryDbVersion({ models });

export const serviceReadinessViewerV1 = makeActor({
  definition: defineServiceActor({ name: 'readinessViewer' }),
  version: 1,
  db,
  exposedModels: models,
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({
      token: Schema.Literal('fixture-readiness-token'),
    }),
    authenticate: () =>
      Effect.succeed({ identity: { userId: 'fixture-reader' } }),
  },
  authorize: ({ identity }) =>
    identity.userId === 'fixture-reader'
      ? Effect.void
      : Effect.fail(new ActorAccessDenied()),
  selections: {
    profile: db.findMany(profile),
    membership: db.findMany(exposedMembershipV1),
  },
  contracts: {},
});
