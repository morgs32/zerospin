import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { createProductV1 } from './contracts/createProduct/CreateProductV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { releasePromotion } from './ReleasePromotionV1';
import { reservePromotion } from './ReservePromotionV1';

const db = sdk.makeQueryDbVersion({
  models: { product: productV1, promotionReservation: promotionReservationV1 },
});
export const marketplaceSystemActorV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    product: db.findMany(db.models.product),
    promotionReservation: db.findMany(db.models.promotionReservation),
  },
  contracts: {
    createProduct: createProductV1,
    reservePromotion,
    releasePromotion,
  },
});
