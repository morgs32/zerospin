import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import {
  type checkoutItems,
  validCheckoutItems,
  type pricedCheckoutItems,
} from '../../checkoutSubmission';

import { processExternalPaymentDefinitionV1 } from './contracts/processExternalPaymentDefinitionV1';
import { checkout } from './models/checkout/checkout';
import { checkoutV1 } from './models/checkout/CheckoutV1';
import { order } from './models/order/order';
import { orderV1 } from './models/order/OrderV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservation } from './models/promotionReservation/promotionReservation';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { placeOrder } from './PlaceOrderV1';
import {
  halfOffDiscount,
  promotionCapacity,
  promotionReservationStatus,
  promotionUsesWhere,
} from './promotionPolicy';

type IProductPrice = Pick<
  typeof productV1.table.codec.Type,
  'id' | 'name' | 'price'
>;
type IPriceRefusal =
  | 'product-unavailable'
  | 'invalid-item-price'
  | 'invalid-total';
type IRefusalReason = NonNullable<
  typeof checkoutV1.table.codec.Type.refusalReason
>;

function priceItems(
  items: typeof checkoutItems.Type,
  products: readonly IProductPrice[],
  withPromotion: boolean,
) {
  const productsById = new Map(products.map(product => [product.id, product]));
  const pricedItems: (typeof pricedCheckoutItems.Type)[number][] = [];
  let subtotal = 0;
  let refusalReason: IPriceRefusal | null = null;
  for (const item of items) {
    const product = productsById.get(item.productId);
    if (!product) {
      refusalReason ??= 'product-unavailable';
      continue;
    }
    if (!Number.isSafeInteger(product.price) || product.price < 0) {
      refusalReason ??= 'invalid-item-price';
      continue;
    }
    pricedItems.push({ ...item, name: product.name, price: product.price });
    subtotal += product.price * item.quantity;
  }

  if (refusalReason !== null || !Number.isSafeInteger(subtotal)) {
    return {
      refusalReason: refusalReason ?? 'invalid-total',
      terms: { pricedItems, subtotal: null, discount: null, total: null },
    } as const;
  }
  const discount = withPromotion ? halfOffDiscount(subtotal) : 0;
  return {
    refusalReason: null,
    terms: { pricedItems, subtotal, discount, total: subtotal - discount },
  } as const;
}

export const placeOrderExtensionV1 = server.makeServiceContractExtension(
  placeOrder,
  {
    models: {
      checkout: { model: checkoutV1, fields: ['userId', 'submissionId'] },
      product: { model: productV1, fields: ['name', 'price'] },
      promotionReservation: {
        model: promotionReservationV1,
        fields: ['userId', 'cartId', 'promotion', 'expiresAt', 'status'],
      },
    },
    operations: {
      createCheckout: checkoutV1.operations.create,
      createOrder: orderV1.operations.create,
      createCommitment: promotionReservationV1.operations.create,
      commitHold: promotionReservationV1.operations.update,
      processExternalPayment:
        processExternalPaymentDefinitionV1.externalOperation,
    },
    program: Effect.fn('placeOrderV1.program')(function* ({
      commandId,
      db,
      failures,
      operations,
      payload,
    }) {
      const { userId, cartId, submissionId, items, promotion, maximumTotal } =
        payload;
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
      // A refused purchase still settles the User handoff. Its Checkout is a
      // successful write in the same transaction that could have placed an Order.
      const refuse = (
        refusalReason: IRefusalReason,
        terms: Pick<
          typeof checkoutV1.table.codec.Type,
          'pricedItems' | 'subtotal' | 'discount' | 'total'
        > = { pricedItems: [], subtotal: null, discount: null, total: null },
      ) =>
        operations.createCheckout({
          resourceId: checkoutId,
          attributes: {
            ...payload,
            ...terms,
            decisionId: commandId,
            state: 'refused',
            refusalReason,
          },
        });

      if (maximumTotal < 0 || !validCheckoutItems(items)) {
        yield* refuse('invalid-submission');
        return;
      }
      const products = yield* db.findMany(productV1, {
        where: { id: { in: items.map(item => item.productId) } },
        columns: { id: true, name: true, price: true },
      });
      const { refusalReason, terms } = priceItems(
        items,
        products,
        promotion !== null,
      );
      if (refusalReason !== null) {
        yield* refuse(refusalReason, terms);
        return;
      }

      let reservationId:
        | typeof promotionReservationV1.table.codec.Type.id
        | null = null;
      if (promotion) {
        const now = yield* Clock.currentTimeMillis;
        const hold =
          promotion.reservationId === null
            ? undefined
            : yield* db.findFirst(promotionReservationV1, {
                where: { id: { eq: promotion.reservationId } },
              });
        if (
          hold &&
          (hold.userId !== userId ||
            hold.cartId !== cartId ||
            hold.promotion !== promotion.promotion)
        ) {
          yield* refuse('promotion-unavailable', terms);
          return;
        }
        const liveHold =
          hold && promotionReservationStatus(hold, now) === 'reserved';
        if (!liveHold) {
          const allUses = yield* db.findMany(promotionReservationV1, {
            where: promotionUsesWhere(promotion.promotion, now),
            columns: { id: true },
          });
          if (allUses.length >= promotionCapacity) {
            yield* refuse('promotion-unavailable', terms);
            return;
          }
        }

        if (terms.total > maximumTotal) {
          yield* refuse('maximum-total-exceeded', terms);
          return;
        }
        if (liveHold) {
          reservationId = hold.id;
          yield* operations.commitHold({
            resourceId: reservationId,
            attributes: { status: 'committed' },
          });
        } else {
          reservationId = sdk.prefixId(promotionReservation, commandId);
          yield* operations.createCommitment({
            resourceId: reservationId,
            attributes: {
              userId,
              cartId,
              promotion: promotion.promotion,
              expiresAt: null,
              status: 'committed',
            },
          });
        }
      } else if (terms.total > maximumTotal) {
        yield* refuse('maximum-total-exceeded', terms);
        return;
      }

      const orderId = sdk.prefixId(order, commandId);
      const key = `shopping:${orderId}:payment`;
      yield* operations.createCheckout({
        resourceId: checkoutId,
        attributes: {
          ...payload,
          ...terms,
          decisionId: commandId,
          state: 'placed',
          refusalReason: null,
        },
      });
      yield* operations.createOrder({
        resourceId: orderId,
        attributes: {
          checkoutId,
          userId,
          items: terms.pricedItems,
          subtotal: terms.subtotal,
          discount: terms.discount,
          total: terms.total,
          reservationId,
          paymentKey: key,
          paymentState: 'pending',
          paymentEvidence: null,
          declineId: null,
          labelState: 'none',
          labelReference: null,
          trackingNumber: null,
          trackingStatus: null,
          trackingRefreshSequence: 0,
          trackingRefreshPending: false,
        },
      });
      yield* operations.processExternalPayment({
        payload: { orderId, key, total: terms.total },
      });
    }),
  },
);
