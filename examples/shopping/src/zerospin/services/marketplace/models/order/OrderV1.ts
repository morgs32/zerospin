import * as sdk from '@zerospin/sdk';

import { pricedCheckoutItems } from '../../../../checkoutSubmission';
import { PaymentEvidence } from '../../../../ShoppingEvidence';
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
    paymentState: sdk.primitives.enum({
      values: [
        'pending',
        'reconciliation-required',
        'declined',
        'paid',
        'cancelled',
      ],
    }),
    paymentEvidence: sdk.primitives.json({
      schema: PaymentEvidence,
      nullable: true,
    }),
    declineId: sdk.primitives.text({ nullable: true }),
    labelState: sdk.primitives.enum({
      values: ['none', 'requested', 'ready', 'reconciliation-required'],
    }),
    labelReference: sdk.primitives.text({ nullable: true }),
    trackingNumber: sdk.primitives.text({ nullable: true }),
    trackingStatus: sdk.primitives.enum({
      values: ['pre_transit', 'in_transit', 'delivered'],
      nullable: true,
    }),
    trackingRefreshSequence: sdk.primitives.integer(),
    trackingRefreshPending: sdk.primitives.boolean(),
  },
  indexes: [{ name: 'order_user', columns: ['userId'] }],
});
