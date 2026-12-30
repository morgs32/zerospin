import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { replayProbeV1 } from './replayProbeV1.ts';
import { sendMessageV1 } from './sendMessageV1.ts';

export const authenticate = vi.fn(() => Effect.die('replay authenticated'));
export const authorize = vi.fn(() =>
  Effect.succeed({ permission: 'writer', note: null }),
);
const db = makeQueryDbVersion({ models: { replayProbe: replayProbeV1 } });

export const memberV1 = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db,
  authentication: {
    identity: makeIdentity({ accountId: primitives.text() }),
    claimsSchema: Schema.Struct({ role: Schema.String }),
    credentialsSchema: Schema.String,
    authenticate,
  },
  accessSchema: Schema.Struct({ permission: Schema.String, note: Schema.Null }),
  authorize,
  selections: { replayProbe: db.findMany(replayProbeV1) },
  guards: {
    sendMessage: ({ identity, claims, access }) =>
      Effect.gen(function* () {
        if (
          identity.accountId !== 'alice' ||
          claims.role !== 'writer' ||
          (yield* access.permission) !== 'writer' ||
          (yield* access.note) !== null
        ) {
          return yield* Effect.die('wrong original guard facts');
        }
      }),
  },
  contracts: { sendMessage: sendMessageV1 },
});
