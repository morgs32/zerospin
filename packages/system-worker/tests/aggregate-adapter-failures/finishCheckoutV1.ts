import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { checkoutStatusV1 } from './checkoutStatusV1.ts';

export function makeFinishCheckout() {
  return makeContract({
    definition: defineAggregateContract('finishCheckout'),
    version: 1,
    payload: {},
    operations: { finish: checkoutStatusV1.operations.create },
    program: ({ operations }) =>
      operations.finish({
        resourceId: 'chs_finished',
        attributes: { reason: 'completed' },
      }),
  });
}
