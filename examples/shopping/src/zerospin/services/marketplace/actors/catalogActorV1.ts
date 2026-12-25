import * as sdk from '@zerospin/sdk';

import { shoppingLogin } from '../../../verifyClerkIdentity';
import { productV1 } from '../models/product/ProductV1';

const db = sdk.makeQueryDbVersion({ models: { product: productV1 } });
export const catalogActorV1 = sdk.makeActor({
  definition: sdk.defineServiceActor({ name: 'catalog' }),
  version: 1,
  db,
  session: { exposedModels: db.models },
  authentication: shoppingLogin,
  contracts: {},
  selections: { product: db.findMany(productV1) },
});
