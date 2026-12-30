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
    cartSubmission: { model: cartSubmissionV1, fields: ['cartId', 'batch'] },
  },
  operations: { completeCartSubmission: cartSubmissionV1.operations.update },
  program: Effect.fn('finishCartSubmissionV1.program')(function* ({
    aggregateId,
    payload,
    outcome,
    db,
    operations,
  }) {
    if (outcome._tag !== 'Success' || payload.userId !== aggregateId) return;
    const batch = yield* db.findFirst(cartSubmissionV1, {
      where: {
        id: { eq: payload.submissionId },
        cartId: { eq: payload.cartId },
      },
    });
    if (batch?.batch) {
      // Release the frozen batch while keeping its identity unavailable for new units.
      yield* operations.completeCartSubmission({
        resourceId: batch.id,
        attributes: { batch: null },
      });
    }
  }),
});
