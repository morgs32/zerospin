import { defineAggregateContract } from '@zerospin/sdk';
import { makeContinuation } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { placeOrder } from '../../../services/marketplace/PlaceOrderV1';
import { cartSubmissionV1 } from '../models/cartSubmission/CartSubmissionV1';

export const finishCartSubmissionV1 = makeContinuation({
  definition: defineAggregateContract('finishCartSubmission'),
  version: 1,
  continues: placeOrder,
  models: {
    cartSubmission: {
      model: cartSubmissionV1,
      fields: ['cartId', 'batch', 'submissionFailureId'],
    },
  },
  operations: { updateCartSubmission: cartSubmissionV1.operations.update },
  program: Effect.fn('finishCartSubmissionV1.program')(function* ({
    aggregateId,
    commandId,
    payload,
    outcome,
    db,
    operations,
  }) {
    if (payload.userId !== aggregateId) return;
    const submission = yield* db.findFirst(cartSubmissionV1, {
      where: {
        id: { eq: payload.submissionId },
        cartId: { eq: payload.cartId },
        submissionFailureId: { isNull: true },
      },
    });
    if (!submission?.batch) return;

    // Marketplace also commits a Checkout when it refuses the purchase.
    yield* operations.updateCartSubmission({
      resourceId: submission.id,
      attributes:
        outcome._tag === 'Success'
          ? { batch: null }
          : { submissionFailureId: commandId },
    });
  }),
});
