import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { authentication } from '../authenticate.ts';
import { assetV1 } from '../models/assetV1.ts';

const models = { asset: assetV1 };
const db = makeQueryDbVersion({ models });
export const ownerV1 = makeActor({
  definition: defineAggregateActor({ name: 'owner' }),
  version: 1,
  authentication,
  db,
  session: { exposedModels: models },
  contracts: {},
  authorize: ({ aggregateId, identity }) =>
    aggregateId === identity.userId
      ? Effect.void
      : Effect.fail(makeZerospinError('user-aggregate-identity-mismatch')),
  selections: { asset: db.findMany(assetV1) },
});
