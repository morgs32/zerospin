import { makeCommandOperation } from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { marketplaceService } from '../../../services/marketplace/marketplaceService';
import { placeOrder } from '../../../services/marketplace/PlaceOrderV1';
import { cartSubmissionV1 } from '../models/cartSubmission/CartSubmissionV1';

import { checkoutV1 } from './checkoutV1';
import { finishCartSubmissionV1 } from './finishCartSubmissionV1';

export const checkoutExtensionV1 = server.makeAggregateContractExtension(
  checkoutV1,
  {
    models: { cartSubmission: { model: cartSubmissionV1, fields: ['batch'] } },
    operations: {
      placeOrder: makeCommandOperation({
        destination: { service: marketplaceService, version: 1 },
        contract: placeOrder,
        continuation: finishCartSubmissionV1,
      }),
    },
    program: Effect.fn('checkoutExtensionV1.program')(function* ({
      payload,
      aggregateId,
      db,
      failures,
      operations,
    }) {
      const { cartId, submissionId } = payload;
      // The extension sees the pending batch written by User.checkout in this transaction.
      const submission = yield* db.findFirst(cartSubmissionV1, {
        where: { id: { eq: submissionId } },
      });
      if (!submission?.batch) {
        return yield* failures.invalidCart.make({
          message: 'Checkout requires a pending cart submission.',
        });
      }
      yield* operations.placeOrder({
        payload: {
          userId: aggregateId,
          cartId,
          submissionId,
          ...submission.batch,
        },
      });
    }),
  },
);
