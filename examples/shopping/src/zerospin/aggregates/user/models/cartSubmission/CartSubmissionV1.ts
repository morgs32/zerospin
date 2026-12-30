import * as sdk from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

import {
  checkoutItems,
  checkoutPromotion,
  checkoutSubmission,
} from '../../../../checkoutSubmission';

import { cartSubmission } from './cartSubmission';

export const cartSubmissionV1 = sdk.makeModel({
  definition: cartSubmission,
  version: 1,
  attributes: {
    cartId: checkoutSubmission.cartId,
    batch: sdk.primitives.json({
      schema: Schema.Struct({
        items: checkoutItems,
        promotion: Schema.NullOr(checkoutPromotion),
        maximumTotal: Schema.Int,
      }),
      nullable: true,
    }),
  },
  indexes: [],
});
