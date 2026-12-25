import { makeServiceSessionDefinition } from '@zerospin/browser';

import { productV1 } from './services/marketplace/models/product/ProductV1';
import { shopperIdentity } from './shopperIdentity';

export const catalogSessionDefinition = makeServiceSessionDefinition({
  identity: shopperIdentity,
  systemName: 'shopping',
  actorName: 'catalog',
  actorVersion: 1,
  serviceVersion: 1,
  serviceName: 'marketplace',
  sessionName: 'catalogSession',
  models: { product: productV1 },
});
