import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { checkoutAuthorization } from './checkoutAuthorizationDefinitionV1.ts';
import { PaymentProvider } from './paymentLayer.ts';
import { payment } from './paymentV1.ts';

export const recordCheckoutAuthorization = makeContinuation({
  definition: defineAggregateContract('recordCheckoutAuthorization'),
  version: 1,
  continues: checkoutAuthorization,
  models: {},
  operations: { create: payment.operations.create },
  program: Effect.fn(function* ({ commandId, payload, outcome, operations }) {
    if (outcome._tag === 'Failure') return;
    const { releaseVersion } = yield* PaymentProvider;
    return yield* operations.create({
      resourceId: payload.paymentId,
      attributes: {
        decision: `authorized ${outcome.success} on checkout@${releaseVersion}`,
        commandId,
      },
    });
  }),
});
