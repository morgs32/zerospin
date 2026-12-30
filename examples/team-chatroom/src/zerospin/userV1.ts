import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { ownerV1 } from './actors/ownerV1.ts';
import { registerAssetV1 } from './contracts/registerAssetV1.ts';
import { assetV1 } from './models/assetV1.ts';

const models = { asset: assetV1 };

export const userV1 = makeAggregate({
  definition: defineAggregate({ name: 'user' }),
  version: 1,
  models,
  contracts: { registerAsset: registerAssetV1 },
  actors: {
    owner: ownerV1,
  },

  api: {
    ownsOriginal: {
      input: Schema.Struct({ assetId: Schema.NonEmptyString }),
      execute: (
        db: IContractReadDb<typeof models>,
        { assetId }: { assetId: string },
      ) =>
        db
          .findFirst(assetV1, {
            where: { assetId: { eq: assetId } },
          })
          .pipe(Effect.map(asset => Boolean(asset))),
    },
  },
});
