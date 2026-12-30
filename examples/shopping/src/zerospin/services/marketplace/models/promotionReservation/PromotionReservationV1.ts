import * as sdk from '@zerospin/sdk';

import { cart } from '../../../../aggregates/user/models/cart/cart';
import { halfOffPromotion, reservationStatuses } from '../../promotionPolicy';

import { promotionReservation } from './promotionReservation';

export const promotionReservationV1 = sdk.makeModel({
  definition: promotionReservation,
  version: 1,
  attributes: {
    userId: sdk.primitives.text(),
    cartId: sdk.modelId({ model: cart }),
    promotion: sdk.primitives.enum({ values: [halfOffPromotion] }),
    expiresAt: sdk.primitives.integer({ nullable: true }),
    status: sdk.primitives.enum({ values: reservationStatuses }),
  },
  indexes: [{ name: 'reservation_user', columns: ['userId'] }],
});
