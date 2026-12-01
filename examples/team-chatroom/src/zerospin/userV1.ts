import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { findFirst } from '@zerospin/core/contracts/findFirst';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { ownerV1 } from './actors/ownerV1.ts';
import { registerAssetV1 } from './contracts/registerAssetV1.ts';
import { assetV1 } from './models/assetV1.ts';

const models = { asset: assetV1 };

export const userV1 = makeAggregateRelease(defineAggregate({ name: 'user' }), {
  version: 1,
  models,
  actors: { owner: ownerV1 },
  system: { registerAsset: registerAssetV1 },
  api: {
    ownsOriginal: {
      input: Schema.Struct({ assetId: Schema.NonEmptyString }),
      execute: (
        db: IContractReadDb<typeof models>,
        { assetId }: { assetId: string },
      ) =>
        findFirst({
          db,
          model: db.models.asset,
          where: { assetId: { eq: assetId } },
        }).pipe(Effect.map(asset => Boolean(asset))),
    },
  },
});
