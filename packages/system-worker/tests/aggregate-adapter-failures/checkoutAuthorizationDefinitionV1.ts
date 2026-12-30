import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const checkoutAuthorization = defineAggregateExternalContract({
  name: 'checkoutAuthorization',
  version: 1,
  payload: { paymentId: primitives.id({ abbreviation: 'pay' }) },
  response: Schema.NumberFromString,
});
