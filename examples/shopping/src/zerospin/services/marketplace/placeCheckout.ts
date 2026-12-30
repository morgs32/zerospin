import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IRecordingOperations } from '@zerospin/core/contracts/operationDefinition';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import * as sdk from '@zerospin/sdk';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import {
  type checkoutItems,
  type pricedCheckoutItems,
  validCheckoutItems,
} from '../../checkoutSubmission';

import { processExternalPaymentDefinitionV1 } from './contracts/processExternalPaymentDefinitionV1';
import type { checkoutV1 } from './models/checkout/CheckoutV1';
import { order } from './models/order/order';
import { orderV1 } from './models/order/OrderV1';
import { productV1 } from './models/product/ProductV1';
import { promotionReservation } from './models/promotionReservation/promotionReservation';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import {
  halfOffDiscount,
  promotionCapacity,
  promotionReservationStatus,
  promotionUsesWhere,
} from './promotionPolicy';

export const checkoutPlacementModels = {
  product: { model: productV1, fields: ['name', 'price'] },
  promotionReservation: {
    model: promotionReservationV1,
    fields: ['userId', 'cartId', 'promotion', 'expiresAt', 'status'],
  },
} as const;

export const checkoutPlacementOperations = {
  createOrder: orderV1.operations.create,
  createCommitment: promotionReservationV1.operations.create,
  commitHold: promotionReservationV1.operations.update,
  processExternalPayment: processExternalPaymentDefinitionV1.externalOperation,
};

type IProductPrice = Pick<
  typeof productV1.table.codec.Type,
  'id' | 'name' | 'price'
>;
type IPriceRefusal =
  | 'product-unavailable'
  | 'invalid-item-price'
  | 'invalid-total';
type ICheckout = typeof checkoutV1.table.codec.Type;
type ICheckoutOperations = IRecordingOperations<typeof checkoutV1.operations>;
type IRefusalReason = NonNullable<ICheckout['refusalReason']>;
type IPricedTerms = Pick<
  ICheckout,
  'pricedItems' | 'subtotal' | 'discount' | 'total'
>;
type ICheckoutDecision = IPricedTerms &
  Pick<ICheckout, 'promotion' | 'maximumTotal' | 'decisionId'> &
  (
    | { state: 'refused'; refusalReason: IRefusalReason }
    | { state: 'placed'; refusalReason: null }
  );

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

// A purchase refusal is a committed Checkout decision. Record it in the same
// command that would commit capacity, create an Order and request payment.
export const placeCheckout = Effect.fn('placeCheckout')(function* (props: {
  commandId: string;
  checkoutId: ICheckout['id'];
  authorization: Pick<
    ICheckout,
    'userId' | 'cartId' | 'items' | 'promotion' | 'maximumTotal'
  >;
  db: IContractReadDb<IProjectedReadModels<typeof checkoutPlacementModels>>;
  operations: IRecordingOperations<typeof checkoutPlacementOperations>;
  writeDecision: (
    attributes: ICheckoutDecision,
  ) => ReturnType<ICheckoutOperations['create' | 'update']>;
}) {
  const {
    commandId,
    checkoutId,
    authorization,
    db,
    operations,
    writeDecision,
  } = props;
  const { userId, cartId, items, promotion, maximumTotal } = authorization;
  const refuse = (
    refusalReason: IRefusalReason,
    terms: IPricedTerms = {
      pricedItems: [],
      subtotal: null,
      discount: null,
      total: null,
    },
  ) =>
    writeDecision({
      ...terms,
      promotion,
      maximumTotal,
      decisionId: commandId,
      state: 'refused',
      refusalReason,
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

  let reservationId: typeof promotionReservationV1.table.codec.Type.id | null =
    null;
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
    if (hold && promotionReservationStatus(hold, now) === 'reserved') {
      reservationId = hold.id;
    } else {
      const allUses = yield* db.findMany(promotionReservationV1, {
        where: promotionUsesWhere(promotion.promotion, now),
        columns: { id: true },
      });
      if (allUses.length >= promotionCapacity) {
        yield* refuse('promotion-unavailable', terms);
        return;
      }
    }
  }

  if (terms.total > maximumTotal) {
    yield* refuse('maximum-total-exceeded', terms);
    return;
  }

  if (promotion) {
    if (reservationId !== null) {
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
  }

  const orderId = sdk.prefixId(order, commandId);
  const key = `shopping:${orderId}:payment`;
  yield* writeDecision({
    ...terms,
    promotion,
    maximumTotal,
    decisionId: commandId,
    state: 'placed',
    refusalReason: null,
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
});
