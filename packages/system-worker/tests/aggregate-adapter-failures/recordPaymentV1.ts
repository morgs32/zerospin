import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { PaymentProvider } from './paymentLayer.ts';
import { paymentRequest } from './paymentRequestDefinitionV1.ts';
import { payment } from './paymentV1.ts';

export const recordPayment = makeContinuation({
  definition: defineAggregateContract('recordPayment'),
  version: 1,
  continues: paymentRequest,
  models: {},
  operations: { create: payment.operations.create },
  program: Effect.fn(function* ({ commandId, payload, outcome, operations }) {
    const { releaseVersion } = yield* PaymentProvider;
    const decision =
      outcome._tag === 'Success' ? outcome.success : outcome.failure.code;
    return yield* operations.create({
      resourceId: payload.paymentId,
      attributes: {
        decision: `${decision} on checkout@${releaseVersion}`,
        commandId,
      },
    });
  }),
});
