import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';

import { assetsSystemActorV1 } from './assetsSystemActorV1';
import { assetV1 } from './AssetV1';

const assets = defineService({ name: 'assets' });

export const assetsV1 = makeService({
  definition: assets,
  version: 1,
  models: { asset: assetV1 },
  actors: {
    system: assetsSystemActorV1,
  },
});
