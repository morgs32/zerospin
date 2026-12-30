import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { assetV1 } from './AssetV1';
import { markAssetReadyV1 } from './MarkAssetReadyV1';
import { reserveAssetV1 } from './ReserveAssetV1';

const assets = defineService({ name: 'assets' });

export const assetsV1 = makeService({
  definition: assets,
  version: 1,
  models: { asset: assetV1 },
  api: {
    findAsset: {
      input: Schema.Struct({ assetId: assetV1.table.codec.fields.id }),
      execute: (db, { assetId }) =>
        db
          .findFirst(assetV1, {
            where: { id: { eq: assetId } },
            columns: {
              ready: true,
              ownerAggregateId: true,
              objectKey: true,
              contentType: true,
            },
          })
          .pipe(Effect.map(asset => asset ?? null)),
    },
  },
  contracts: { reserveAsset: reserveAssetV1, markAssetReady: markAssetReadyV1 },
});
