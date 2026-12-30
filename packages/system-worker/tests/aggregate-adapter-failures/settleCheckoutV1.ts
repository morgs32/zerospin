import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

export const settleCheckout = makeContract({
  definition: defineAggregateContract('settleCheckout'),
  version: 1,
  payload: {
    paymentId: primitives.id({ abbreviation: 'pay' }),
    expiresAt: primitives.integer(),
  },
});
