import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { checkoutAuthorization } from './checkoutAuthorizationDefinitionV1.ts';
import { payment } from './paymentV1.ts';

export const recordCheckoutAuthorization = makeContinuation({
  definition: defineAggregateContract('recordCheckoutAuthorization'),
  version: 1,
  continues: checkoutAuthorization,
  models: {},
  operations: { create: payment.operations.create },
  program: ({ commandId, payload, outcome, operations }) =>
    outcome._tag === 'Success'
      ? operations.create({
          resourceId: payload.paymentId,
          attributes: {
            decision: `authorized ${outcome.success + 1}`,
            commandId,
          },
        })
      : Effect.void,
});
