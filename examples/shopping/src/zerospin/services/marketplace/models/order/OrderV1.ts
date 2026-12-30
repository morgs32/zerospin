import * as sdk from '@zerospin/sdk';

import { pricedCheckoutItems } from '../../../../checkoutSubmission';
import { checkout } from '../checkout/checkout';
import { promotionReservation } from '../promotionReservation/promotionReservation';

import { order } from './order';

export const orderV1 = sdk.makeModel({
  definition: order,
  version: 1,
  attributes: {
    checkoutId: sdk.modelRef({
      model: checkout,
      relation: 'checkout',
      inverse: 'orders',
      nullable: false,
    }),
    userId: sdk.primitives.text(),
    items: sdk.primitives.json({ schema: pricedCheckoutItems }),
    subtotal: sdk.primitives.integer(),
    discount: sdk.primitives.integer(),
    total: sdk.primitives.integer(),
    reservationId: sdk.modelId({ model: promotionReservation, nullable: true }),
    paymentKey: sdk.primitives.text(),
    paymentState: sdk.primitives.enum({ values: ['pending'] }),
  },
  indexes: [{ name: 'order_user', columns: ['userId'] }],
});
