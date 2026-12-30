import * as sdk from '@zerospin/sdk';

import { shopperIdentity } from '../../shopperIdentity';

import { order } from './models/order/order';

export const retryPayment = sdk.makeContract({
  definition: sdk.defineServiceContract('retryPayment'),
  version: 1,
  payload: {
    userId: shopperIdentity.userId,
    orderId: sdk.modelId({ model: order }),
    retryOf: sdk.primitives.text(),
  },
  failures: {
    unavailable: sdk.ContractError.schema({
      code: 'payment-order-unavailable',
    }),
    staleDecline: sdk.ContractError.schema({
      code: 'payment-decline-not-current',
    }),
  },
});
