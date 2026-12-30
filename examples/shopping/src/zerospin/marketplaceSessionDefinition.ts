import { makeServiceSessionDefinition } from '@zerospin/browser';

import { promotionReservationV1 } from './services/marketplace/models/promotionReservation/PromotionReservationV1';
import { shopperIdentity } from './shopperIdentity';

export const marketplaceSessionDefinition = makeServiceSessionDefinition({
  identity: shopperIdentity,
  systemName: 'shopping',
  sessionName: 'marketplaceSession',
  serviceName: 'marketplace',
  serviceVersion: 1,
  actorName: 'shopper',
  actorVersion: 1,
  models: { promotionReservation: promotionReservationV1 },
  contracts: {},
});
