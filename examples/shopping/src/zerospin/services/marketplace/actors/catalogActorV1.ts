import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { shoppingLogin } from '../../../verifyClerkIdentity';
import { productV1 } from '../models/product/ProductV1';

const db = sdk.makeQueryDbVersion({ models: { product: productV1 } });
export const catalogActorV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'catalog' }),
  version: 1,
  db,
  exposedModels: db.models,
  session: {},
  authentication: shoppingLogin,
  contracts: {},
  selections: { product: db.findMany(productV1) },
});
