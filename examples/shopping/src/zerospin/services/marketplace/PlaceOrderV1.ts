import * as sdk from '@zerospin/sdk';

import { checkoutSubmission } from '../../checkoutSubmission';

export const placeOrder = sdk.makeContract({
  definition: sdk.defineServiceContract('placeOrder'),
  version: 1,
  payload: { userId: sdk.primitives.text(), ...checkoutSubmission },
  failures: {
    duplicate: sdk.ContractError.schema({
      code: 'checkout-submission-conflict',
    }),
  },
});
