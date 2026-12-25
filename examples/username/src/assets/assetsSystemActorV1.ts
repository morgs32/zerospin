import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { assetV1 } from './AssetV1';
import { markAssetReadyV1 } from './MarkAssetReadyV1';
import { reserveAssetV1 } from './ReserveAssetV1';

const db = makeQueryDbVersion({ models: { asset: assetV1 } });
export const assetsSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { asset: db.findMany(db.models.asset) },
  contracts: {
    reserveAsset: reserveAssetV1,
    markAssetReady: markAssetReadyV1,
  },
});
