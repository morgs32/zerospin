import * as sdk from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

import { promotionReservation } from '../../../../services/marketplace/models/promotionReservation/promotionReservation';
import { PromotionSchema } from '../../../../services/marketplace/promotionPolicy';
import { purchase } from '../purchase/purchase';

import { cart } from './cart';

export const cartV1 = sdk.makeModel({
  definition: cart,
  version: 1,
  attributes: {
    promotion: sdk.primitives.json({
      nullable: true,
      schema: Schema.Struct({
        promotion: PromotionSchema,
        reservationId: Schema.TemplateLiteral([
          `${promotionReservation.abbreviation}_` as const,
          Schema.String,
        ]),
      }),
    }),
    // Keep the exact Marketplace release observable after clearing the selection.
    lastRemovedReservationId: sdk.modelId({
      model: promotionReservation,
      nullable: true,
    }),
    checkoutPurchaseId: sdk.modelRef({
      nullable: true,
      unique: true,
      model: purchase,
      relation: 'checkoutPurchase',
      inverse: 'checkoutCart',
    }),
  },
  indexes: [],
});
