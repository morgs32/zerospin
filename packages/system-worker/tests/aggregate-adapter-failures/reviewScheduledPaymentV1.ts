import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { paymentResource } from './paymentV1.ts';

export function makeReviewScheduledPayment() {
  return makeContract({
    definition: defineAggregateContract('reviewScheduledPayment'),
    version: 1,
    resource: paymentResource,
  });
}
