import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

import { catalogActorV1 } from './actors/catalogActorV1';
import { shopperActorV1 } from './actors/shopperActorV1';
import { expireReservationV1 } from './ExpireReservationV1';
import { marketplaceService } from './marketplaceService';
import { marketplaceSystemActorV1 } from './marketplaceSystemActorV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';

const models = {
  product: productV1,
  promotionReservation: promotionReservationV1,
};
const FindQuoteProductsInput = Schema.Struct({
  productIds: Schema.mutable(Schema.Array(productV1.table.codec.fields.id)),
});

export const marketplaceServiceReleaseV1 = server.makeService({
  definition: marketplaceService,
  version: 1,
  models,
  contracts: { expireReservation: expireReservationV1 },
  api: {
    findQuoteProducts: {
      input: FindQuoteProductsInput,
      execute: (
        db: IContractReadDb<typeof models>,
        { productIds }: typeof FindQuoteProductsInput.Type,
      ) =>
        db.findMany(productV1, {
          where: { id: { in: productIds } },
          columns: { id: true, name: true, price: true },
        }),
    },
  },
  actors: {
    system: marketplaceSystemActorV1,
    catalog: catalogActorV1,
    shopper: shopperActorV1,
  },
});
