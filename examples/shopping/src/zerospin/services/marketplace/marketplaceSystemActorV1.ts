import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { createProductV1 } from './contracts/createProduct/CreateProductV1';
import { createTrackingLabelV1 } from './contracts/createTrackingLabelV1';
import { updateTrackingInfoV1 } from './contracts/updateTrackingInfoV1';
import { checkoutV1 } from './models/checkout/CheckoutV1';
import { orderV1 } from './models/order/OrderV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { placeOrder } from './PlaceOrderV1';
import { releasePromotion } from './ReleasePromotionV1';
import { reservePromotion } from './ReservePromotionV1';

const db = sdk.makeQueryDbVersion({
  models: {
    product: productV1,
    promotionReservation: promotionReservationV1,
    checkout: checkoutV1,
    order: orderV1,
  },
});
export const marketplaceSystemActorV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    product: db.findMany(db.models.product),
    promotionReservation: db.findMany(db.models.promotionReservation),
    checkout: db.findMany(db.models.checkout),
    order: db.findMany(db.models.order),
  },
  contracts: {
    createProduct: createProductV1,
    createTrackingLabel: createTrackingLabelV1,
    updateTrackingInfo: updateTrackingInfoV1,
    placeOrder,
    reservePromotion,
    releasePromotion,
  },
});
