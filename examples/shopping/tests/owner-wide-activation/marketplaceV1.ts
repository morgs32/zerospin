import { makeService } from '@zerospin/sdk/server';

import { createProductV1 } from '../../src/zerospin/services/marketplace/contracts/createProduct/CreateProductV1.ts';
import { marketplaceService } from '../../src/zerospin/services/marketplace/marketplaceService.ts';
import { productV1 } from '../../src/zerospin/services/marketplace/models/product/ProductV1.ts';

import { catalogObserverV1 } from './catalogObserverV1.ts';

export const marketplaceV1 = makeService({
  definition: marketplaceService,
  version: 1,
  models: { product: productV1 },
  contracts: { createProduct: createProductV1 },
  actors: { catalogObserver: catalogObserverV1 },
});
