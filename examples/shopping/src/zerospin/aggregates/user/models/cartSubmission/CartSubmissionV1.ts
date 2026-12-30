import * as sdk from '@zerospin/sdk';

import {
  CheckoutAuthorizationSchema,
  checkoutSubmission,
} from '../../../../checkoutSubmission';

import { cartSubmission } from './cartSubmission';

export const cartSubmissionV1 = sdk.makeModel({
  definition: cartSubmission,
  version: 1,
  attributes: {
    cartId: checkoutSubmission.cartId,
    batch: sdk.primitives.json({
      schema: CheckoutAuthorizationSchema,
      nullable: true,
    }),
    submissionFailureId: sdk.primitives.text({ nullable: true }),
  },
  indexes: [],
});
