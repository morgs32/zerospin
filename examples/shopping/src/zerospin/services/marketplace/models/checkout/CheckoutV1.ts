import * as sdk from '@zerospin/sdk';

import {
  checkoutSubmission,
  pricedCheckoutItems,
} from '../../../../checkoutSubmission';

import { checkout } from './checkout';

export const checkoutRefusalReasons = [
  'invalid-submission',
  'product-unavailable',
  'invalid-item-price',
  'invalid-total',
  'promotion-unavailable',
  'maximum-total-exceeded',
] as const;

export const checkoutV1 = sdk.makeModel({
  definition: checkout,
  version: 1,
  attributes: {
    userId: sdk.primitives.text(),
    ...checkoutSubmission,
    decisionId: sdk.primitives.text(),
    state: sdk.primitives.enum({ values: ['refused', 'placed', 'cancelled'] }),
    refusalReason: sdk.primitives.enum({
      values: checkoutRefusalReasons,
      nullable: true,
    }),
    pricedItems: sdk.primitives.json({ schema: pricedCheckoutItems }),
    subtotal: sdk.primitives.integer({ nullable: true }),
    discount: sdk.primitives.integer({ nullable: true }),
    total: sdk.primitives.integer({ nullable: true }),
  },
  indexes: [
    { name: 'checkout_user', columns: ['userId'] },
    {
      name: 'checkout_submission',
      columns: ['userId', 'submissionId'],
      unique: true,
    },
  ],
});
