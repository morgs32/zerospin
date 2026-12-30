import * as sdk from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

import { shopperIdentity } from '../../shopperIdentity';

import { checkout } from './models/checkout/checkout';
import { PromotionSchema } from './promotionPolicy';

export const retryCheckout = sdk.makeContract({
  definition: sdk.defineServiceContract('retryCheckout'),
  version: 1,
  payload: {
    userId: shopperIdentity.userId,
    checkoutId: sdk.modelId({ model: checkout }),
    retryOf: sdk.primitives.text(),
    authorizedTerms: sdk.primitives.json({
      schema: Schema.Struct({
        promotion: Schema.NullOr(PromotionSchema),
        maximumTotal: Schema.Natural,
      }),
    }),
  },
  failures: {
    unavailable: sdk.ContractError.schema({ code: 'checkout-unavailable' }),
    staleDecision: sdk.ContractError.schema({
      code: 'checkout-decision-not-current',
    }),
  },
});
