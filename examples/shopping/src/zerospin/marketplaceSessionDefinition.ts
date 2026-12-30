import { makeServiceSessionDefinition } from '@zerospin/browser';

import { checkoutV1 } from './services/marketplace/models/checkout/CheckoutV1';
import { orderV1 } from './services/marketplace/models/order/OrderV1';
import { promotionReservationV1 } from './services/marketplace/models/promotionReservation/PromotionReservationV1';
import { retryCheckout } from './services/marketplace/RetryCheckoutV1';
import { retryPayment } from './services/marketplace/RetryPaymentV1';
import { shopperIdentity } from './shopperIdentity';

export const marketplaceSessionDefinition = makeServiceSessionDefinition({
  identity: shopperIdentity,
  systemName: 'shopping',
  sessionName: 'marketplaceSession',
  serviceName: 'marketplace',
  serviceVersion: 1,
  actorName: 'shopper',
  actorVersion: 1,
  models: {
    promotionReservation: promotionReservationV1,
    checkout: checkoutV1,
    order: orderV1,
  },
  contracts: { retryCheckout, retryPayment },
});
