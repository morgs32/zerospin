import * as server from '@zerospin/sdk/server';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { checkoutV1 } from './models/checkout/CheckoutV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import {
  checkoutPlacementModels,
  checkoutPlacementOperations,
  placeCheckout,
} from './placeCheckout';
import { retryCheckout } from './RetryCheckoutV1';

export const retryCheckoutExtensionV1 = server.makeServiceContractExtension(
  retryCheckout,
  {
    models: {
      checkout: {
        model: checkoutV1,
        fields: ['userId', 'cartId', 'items', 'state', 'decisionId'],
      },
      product: checkoutPlacementModels.product,
      promotionReservation: checkoutPlacementModels.promotionReservation,
    },
    operations: {
      updateCheckout: checkoutV1.operations.update,
      ...checkoutPlacementOperations,
    },
    program: Effect.fn('retryCheckoutV1.program')(function* ({
      commandId,
      db,
      failures,
      operations,
      payload,
    }) {
      const { userId, checkoutId, retryOf, authorizedTerms } = payload;
      const checkout = yield* db.findFirst(checkoutV1, {
        where: { id: { eq: checkoutId }, userId: { eq: userId } },
      });
      if (!checkout) {
        return yield* failures.unavailable.make({
          message: 'This checkout is unavailable.',
        });
      }
      if (checkout.decisionId !== retryOf) {
        return yield* failures.staleDecision.make({
          message: 'This checkout decision is no longer current.',
        });
      }
      if (checkout.state !== 'refused' && checkout.state !== 'cancelled') {
        return yield* failures.unavailable.make({
          message: 'This checkout is unavailable.',
        });
      }

      const { promotion, maximumTotal } = authorizedTerms;
      const hold =
        promotion === null
          ? undefined
          : yield* db.findFirst(promotionReservationV1, {
              where: {
                userId: { eq: checkout.userId },
                cartId: { eq: checkout.cartId },
                promotion: { eq: promotion },
                status: { eq: 'reserved' },
                expiresAt: { gt: yield* Clock.currentTimeMillis },
              },
              columns: { id: true },
            });

      // Replacing the current decision also consumes it when repricing refuses
      // the new authorization. Both outcomes use this admitted command's ID.
      yield* placeCheckout({
        commandId,
        checkoutId,
        authorization: {
          userId: checkout.userId,
          cartId: checkout.cartId,
          items: checkout.items,
          promotion:
            promotion === null
              ? null
              : { promotion, reservationId: hold?.id ?? null },
          maximumTotal,
        },
        db,
        operations,
        writeDecision: decision =>
          operations.updateCheckout({
            resourceId: checkoutId,
            attributes: decision,
          }),
      });
    }),
  },
);
