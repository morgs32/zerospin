import * as server from '@zerospin/sdk/server';

import { ShoppingProvidersLive } from '../../ShoppingProvidersLive';

import { catalogActorV1 } from './actors/catalogActorV1';
import { shopperActorV1 } from './actors/shopperActorV1';
import { createExternalTrackingLabelV1 } from './contracts/createExternalTrackingLabelV1';
import { createProductV1 } from './contracts/createProduct/CreateProductV1';
import { createTrackingLabelV1 } from './contracts/createTrackingLabelV1';
import { processExternalPaymentV1 } from './contracts/processExternalPaymentV1';
import { refreshExternalTrackingInfoV1 } from './contracts/refreshExternalTrackingInfoV1';
import { updateTrackingInfoV1 } from './contracts/updateTrackingInfoV1';
import { expireReservationV1 } from './ExpireReservationV1';
import { marketplaceService } from './marketplaceService';
import { checkoutV1 } from './models/checkout/CheckoutV1';
import { orderV1 } from './models/order/OrderV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { placeOrderExtensionV1 } from './PlaceOrderExtensionV1';
import { placeOrder } from './PlaceOrderV1';
import { releasePromotion } from './ReleasePromotionV1';
import { reservePromotion } from './ReservePromotionV1';
import { retryCheckoutExtensionV1 } from './RetryCheckoutExtensionV1';
import { retryPaymentExtensionV1 } from './RetryPaymentExtensionV1';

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
  contracts: {
    createProduct: createProductV1,
    placeOrder,
    reservePromotion,
    releasePromotion,
    expireReservation: expireReservationV1,
    createTrackingLabel: createTrackingLabelV1,
    updateTrackingInfo: updateTrackingInfoV1,
  },
  extensions: {
    placeOrder: placeOrderExtensionV1,
    retryCheckout: retryCheckoutExtensionV1,
    retryPayment: retryPaymentExtensionV1,
  },
  external: {
    processExternalPayment: processExternalPaymentV1,
    createExternalTrackingLabel: createExternalTrackingLabelV1,
    refreshExternalTrackingInfo: refreshExternalTrackingInfoV1,
  },
  actors: {
    catalog: catalogActorV1,
    shopper: shopperActorV1,
  },
});
