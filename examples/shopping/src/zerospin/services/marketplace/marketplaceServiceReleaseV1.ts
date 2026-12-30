import * as server from '@zerospin/sdk/server';

import { ShoppingProvidersLive } from '../../ShoppingProvidersLive';

import { catalogActorV1 } from './actors/catalogActorV1';
import { shopperActorV1 } from './actors/shopperActorV1';
import { processExternalPaymentV1 } from './contracts/processExternalPaymentV1';
import { expireReservationV1 } from './ExpireReservationV1';
import { marketplaceService } from './marketplaceService';
import { marketplaceSystemActorV1 } from './marketplaceSystemActorV1';
import { checkoutV1 } from './models/checkout/CheckoutV1';
import { orderV1 } from './models/order/OrderV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { placeOrderExtensionV1 } from './PlaceOrderExtensionV1';

export const marketplaceServiceReleaseV1 = server.makeService({
  definition: marketplaceService,
  version: 1,
  layer: ShoppingProvidersLive,
  models: {
    product: productV1,
    promotionReservation: promotionReservationV1,
    checkout: checkoutV1,
    order: orderV1,
  },
  contracts: { expireReservation: expireReservationV1 },
  extensions: { placeOrder: placeOrderExtensionV1 },
  external: { processExternalPayment: processExternalPaymentV1 },
  actors: {
    system: marketplaceSystemActorV1,
    catalog: catalogActorV1,
    shopper: shopperActorV1,
  },
});
