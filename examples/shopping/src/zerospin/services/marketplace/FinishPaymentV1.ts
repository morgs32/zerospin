import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { processExternalPaymentDefinitionV1 } from './contracts/processExternalPaymentDefinitionV1';
import { orderV1 } from './models/order/OrderV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';

export const finishPaymentV1 = server.makeContinuation({
  definition: sdk.defineServiceContract('finishPayment'),
  version: 1,
  continues: processExternalPaymentDefinitionV1,
  models: {
    order: {
      model: orderV1,
      fields: ['paymentKey', 'paymentState', 'total', 'reservationId'],
    },
    promotionReservation: {
      model: promotionReservationV1,
      fields: ['status', 'expiresAt'],
    },
  },
  operations: {
    updateOrder: orderV1.operations.update,
    updateReservation: promotionReservationV1.operations.update,
  },
  program: Effect.fn('finishPaymentV1.program')(function* (props) {
    const { commandId, db, operations, outcome, payload } = props;
    const { orderId, key, total } = payload;
    const order = yield* db.findFirst(orderV1, {
      where: { id: { eq: orderId } },
    });
    if (
      order?.paymentState !== 'pending' ||
      order.paymentKey !== key ||
      order.total !== total
    ) {
      return;
    }

    const evidence = outcome._tag === 'Success' ? outcome.success : null;
    const reservation =
      order.reservationId === null
        ? undefined
        : yield* db.findFirst(promotionReservationV1, {
            where: { id: { eq: order.reservationId } },
          });
    if (
      evidence === null ||
      evidence.key !== key ||
      evidence.total !== total ||
      !evidence.reference.trim() ||
      !evidence.evidence.trim() ||
      (order.reservationId !== null && reservation?.status !== 'committed')
    ) {
      // The provider may have charged. Keep the active key and committed capacity.
      yield* operations.updateOrder({
        resourceId: orderId,
        attributes: { paymentState: 'reconciliation-required' },
      });
      return;
    }

    if (reservation) {
      let status: 'redeemed' | 'released' | 'reserved' | 'expired' = 'redeemed';
      if (evidence.state === 'declined') {
        const { expiresAt } = reservation;
        if (expiresAt === null) {
          status = 'released';
        } else {
          const now = yield* Clock.currentTimeMillis;
          status = now < expiresAt ? 'reserved' : 'expired';
        }
      }
      yield* operations.updateReservation({
        resourceId: reservation.id,
        attributes: { status },
      });
    }
    yield* operations.updateOrder({
      resourceId: orderId,
      attributes: {
        paymentState: evidence.state,
        paymentEvidence: evidence,
        declineId: evidence.state === 'declined' ? commandId : null,
      },
    });
  }),
});
