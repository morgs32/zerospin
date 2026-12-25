import * as sdk from '@zerospin/sdk';

import { createProductV1 } from './contracts/createProduct/CreateProductV1';
import { productV1 } from './models/product/ProductV1';

const db = sdk.makeQueryDbVersion({ models: { product: productV1 } });
export const marketplaceSystemActorV1 = sdk.makeActor({
  definition: sdk.defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: { product: db.findMany(db.models.product) },
  contracts: { createProduct: createProductV1 },
});
