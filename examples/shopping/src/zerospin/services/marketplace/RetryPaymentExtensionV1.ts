import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { processExternalPaymentDefinitionV1 } from './contracts/processExternalPaymentDefinitionV1';
import { checkoutV1 } from './models/checkout/CheckoutV1';
import { orderV1 } from './models/order/OrderV1';
import { promotionReservation } from './models/promotionReservation/promotionReservation';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import {
  promotionCapacity,
  promotionReservationStatus,
  promotionUsesWhere,
} from './promotionPolicy';
import { retryPayment } from './RetryPaymentV1';

export const retryPaymentExtensionV1 = server.makeServiceContractExtension(
  retryPayment,
  {
    models: {
      order: {
        model: orderV1,
        fields: [
          'checkoutId',
          'userId',
          'paymentState',
          'declineId',
          'reservationId',
          'total',
        ],
      },
      checkout: {
        model: checkoutV1,
        fields: ['userId', 'cartId', 'promotion', 'state'],
      },
      promotionReservation: {
        model: promotionReservationV1,
        fields: ['userId', 'cartId', 'promotion', 'status', 'expiresAt'],
      },
    },
    operations: {
      updateCheckout: checkoutV1.operations.update,
      updateOrder: orderV1.operations.update,
      commitHold: promotionReservationV1.operations.update,
      createCommitment: promotionReservationV1.operations.create,
      processExternalPayment:
        processExternalPaymentDefinitionV1.externalOperation,
    },
    program: Effect.fn('retryPaymentV1.program')(function* (props) {
      const { commandId, db, failures, operations, payload } = props;
      const { orderId, userId, retryOf } = payload;
      const order = yield* db.findFirst(orderV1, {
        where: { id: { eq: orderId } },
      });
      if (!order || order.userId !== userId) {
        return yield* failures.unavailable.make({
          message: 'This order is unavailable.',
        });
      }
      if (order.paymentState !== 'declined' || order.declineId !== retryOf) {
        return yield* failures.staleDecline.make({
          message: 'This payment decline is no longer current.',
        });
      }
      const checkout = yield* db.findFirst(checkoutV1, {
        where: { id: { eq: order.checkoutId }, userId: { eq: userId } },
      });
      if (checkout?.state !== 'placed') {
        return yield* failures.unavailable.make({
          message: 'This order is unavailable.',
        });
      }

      let reservationId = order.reservationId;
      if (checkout.promotion) {
        const now = yield* Clock.currentTimeMillis;
        const {
          cartId,
          promotion: { promotion },
        } = checkout;
        const hold =
          reservationId === null
            ? undefined
            : yield* db.findFirst(promotionReservationV1, {
                where: {
                  id: { eq: reservationId },
                  userId: { eq: userId },
                  cartId: { eq: cartId },
                  promotion: { eq: promotion },
                },
              });
        if (hold && promotionReservationStatus(hold, now) === 'reserved') {
          yield* operations.commitHold({
            resourceId: hold.id,
            attributes: { status: 'committed' },
          });
        } else {
          const used = yield* db.findMany(promotionReservationV1, {
            where: promotionUsesWhere(promotion, now),
            columns: { id: true },
          });
          if (used.length >= promotionCapacity) {
            yield* operations.updateOrder({
              resourceId: orderId,
              attributes: { paymentState: 'cancelled', declineId: null },
            });
            yield* operations.updateCheckout({
              resourceId: checkout.id,
              attributes: {
                state: 'cancelled',
                decisionId: commandId,
                refusalReason: 'promotion-unavailable',
              },
            });
            return;
          }
          reservationId = sdk.prefixId(promotionReservation, commandId);
          yield* operations.createCommitment({
            resourceId: reservationId,
            attributes: {
              userId,
              cartId,
              promotion,
              expiresAt: null,
              status: 'committed',
            },
          });
        }
      }

      const key = `shopping:${orderId}:payment:${commandId}`;
      yield* operations.updateOrder({
        resourceId: orderId,
        attributes: {
          reservationId,
          paymentKey: key,
          paymentState: 'pending',
          paymentEvidence: null,
          declineId: null,
        },
      });
      yield* operations.processExternalPayment({
        payload: { orderId, key, total: order.total },
      });
    }),
  },
);
