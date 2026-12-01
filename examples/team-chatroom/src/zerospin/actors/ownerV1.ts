import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { authentication } from '../authenticate.ts';
import { assetV1 } from '../models/assetV1.ts';

const models = { asset: assetV1 };
const db = makeQueryDbVersion({ models });
export const ownerV1 = makeAggregateActorRelease(
  defineAggregateActor({ name: 'owner' }),
  {
    version: 1,
    authentication,
    db,
    exposedModels: models,
    contracts: {},
    authorize: ({ aggregateId, claims }) =>
      aggregateId === claims.userId
        ? Effect.void
        : Effect.fail(makeZerospinError('user-aggregate-identity-mismatch')),
    selections: { asset: db.query.asset.findMany({}) },
  },
);
