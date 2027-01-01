import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { ShoppingProvidersLive } from '../../ShoppingProvidersLive';

import { catalogActorV1 } from './actors/catalogActorV1';
import { shopperActorV1 } from './actors/shopperActorV1';
import { createExternalTrackingLabelV1 } from './contracts/createExternalTrackingLabelV1';
import { createProductV1 } from './contracts/createProduct/CreateProductV1';
import { createTrackingLabelV1 } from './contracts/createTrackingLabelV1';
import { processExternalPaymentV1 } from './contracts/processExternalPaymentV1';
import { refreshExternalTrackingInfoV1 } from './contracts/refreshExternalTrackingInfoV1';
import { updateTrackingInfoV1 } from './contracts/updateTrackingInfoV1';
import { expireReservationV1 } from './ExpireReservationV1';
import { marketplaceService } from './marketplaceService';
import { checkoutV1 } from './models/checkout/CheckoutV1';
import { orderV1 } from './models/order/OrderV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { placeOrderExtensionV1 } from './PlaceOrderExtensionV1';
import { placeOrder } from './PlaceOrderV1';
import { reservationExpiry } from './promotionPolicy';
import { releasePromotion } from './ReleasePromotionV1';
import { reservePromotion } from './ReservePromotionV1';
import { retryCheckoutExtensionV1 } from './RetryCheckoutExtensionV1';
import { retryPaymentExtensionV1 } from './RetryPaymentExtensionV1';

function isReservationId(value: string): value is `prv_${string}` {
  return value.startsWith(`${promotionReservationV1.abbreviation}_`);
}

export const marketplaceServiceReleaseV1 = server.makeService({
  definition: marketplaceService,
  version: 1,
  layer: ShoppingProvidersLive,
  models: {
    product: productV1,
    promotionReservation: promotionReservationV1,
    checkout: checkoutV1,
    order: orderV1,
  },
  contracts: {
    createProduct: createProductV1,
    placeOrder,
    reservePromotion,
    releasePromotion,
    createTrackingLabel: createTrackingLabelV1,
    updateTrackingInfo: updateTrackingInfoV1,
  },
  scheduledContracts: { expireReservation: expireReservationV1 },
  onEvaluatedCommand: ({
    command,
    db,
    scheduleCommand,
    cancelScheduledCommand,
  }) =>
    Effect.gen(function* () {
      if (
        command.outcome._tag !== 'Success' ||
        command.commandName === expireReservationV1.commandName
      ) {
        return;
      }
      const changed = new Set<`prv_${string}`>();
      for (const operation of command.operations) {
        if (
          'modelName' in operation &&
          operation.modelName === promotionReservationV1.modelName &&
          isReservationId(operation.resourceId)
        ) {
          changed.add(operation.resourceId);
        }
      }
      for (const resourceId of changed) {
        const reservation = yield* db.findFirst(promotionReservationV1, {
          where: { id: { eq: resourceId } },
        });
        const dueAt = reservation ? reservationExpiry(reservation) : null;
        const key = `expiry/${resourceId}`;
        if (dueAt === null) {
          yield* cancelScheduledCommand(key);
        } else {
          yield* scheduleCommand(expireReservationV1, {
            key,
            at: dueAt,
            payload: { resourceId, dueAt },
          });
        }
      }
    }),
  extensions: {
    placeOrder: placeOrderExtensionV1,
    retryCheckout: retryCheckoutExtensionV1,
    retryPayment: retryPaymentExtensionV1,
  },
  external: {
    processExternalPayment: processExternalPaymentV1,
    createExternalTrackingLabel: createExternalTrackingLabelV1,
    refreshExternalTrackingInfo: refreshExternalTrackingInfoV1,
  },
  actors: {
    catalog: catalogActorV1,
    shopper: shopperActorV1,
  },
});
