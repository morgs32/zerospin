import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { checkout } from './models/checkout/checkout';
import { checkoutV1 } from './models/checkout/CheckoutV1';
import {
  checkoutPlacementModels,
  checkoutPlacementOperations,
  placeCheckout,
} from './placeCheckout';
import { placeOrder } from './PlaceOrderV1';

export const placeOrderExtensionV1 = server.makeServiceContractExtension(
  placeOrder,
  {
    models: {
      checkout: { model: checkoutV1, fields: ['userId', 'submissionId'] },
      product: checkoutPlacementModels.product,
      promotionReservation: checkoutPlacementModels.promotionReservation,
    },
    operations: {
      createCheckout: checkoutV1.operations.create,
      ...checkoutPlacementOperations,
    },
    program: Effect.fn('placeOrderV1.program')(function* ({
      commandId,
      db,
      failures,
      operations,
      payload,
    }) {
      const { userId, submissionId } = payload;
      const previous = yield* db.findFirst(checkoutV1, {
        where: {
          userId: { eq: userId },
          submissionId: { eq: submissionId },
        },
      });
      if (previous) {
        return yield* failures.duplicate.make({
          message: 'Marketplace already decided this cart submission.',
        });
      }

      const checkoutId = sdk.prefixId(checkout, commandId);
      yield* placeCheckout({
        commandId,
        checkoutId,
        authorization: payload,
        db,
        operations,
        writeDecision: decision =>
          operations.createCheckout({
            resourceId: checkoutId,
            attributes: { ...payload, ...decision },
          }),
      });
    }),
  },
);
