import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { registerAssetV1 } from './contracts/registerAssetV1.ts';
import { assetV1 } from './models/assetV1.ts';

const db = makeQueryDbVersion({ models: { asset: assetV1 } });
export const userSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: { asset: db.findMany(db.models.asset) },
  contracts: { registerAsset: registerAssetV1 },
});
