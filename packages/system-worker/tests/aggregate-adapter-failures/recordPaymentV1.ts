import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';

import { paymentRequest } from './paymentRequestDefinitionV1.ts';
import { payment } from './paymentV1.ts';

export const recordPayment = makeContinuation({
  definition: defineAggregateContract('recordPayment'),
  version: 1,
  continues: paymentRequest,
  models: {},
  operations: { create: payment.operations.create },
  program: ({ commandId, payload, outcome, operations }) =>
    operations.create({
      resourceId: payload.paymentId,
      attributes: {
        decision:
          outcome._tag === 'Success' ? outcome.success : outcome.failure.code,
        commandId,
      },
    }),
});
