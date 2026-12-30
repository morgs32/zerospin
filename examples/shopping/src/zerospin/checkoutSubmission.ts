import * as sdk from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

import { cart } from './aggregates/user/models/cart/cart';
import { cartItem } from './aggregates/user/models/cartItem/cartItem';
import { cartSubmission } from './aggregates/user/models/cartSubmission/cartSubmission';
import { product } from './services/marketplace/models/product/product';
import { promotionReservation } from './services/marketplace/models/promotionReservation/promotionReservation';
import { PromotionSchema } from './services/marketplace/promotionPolicy';

const checkoutItem = Schema.Struct({
  cartItemId: sdk.makeIdSchema(cartItem),
  productId: sdk.makeIdSchema(product),
  quantity: Schema.Number,
});

export const checkoutItems = Schema.Array(checkoutItem);
export const checkoutPromotion = Schema.Struct({
  promotion: PromotionSchema,
  reservationId: Schema.NullOr(sdk.makeIdSchema(promotionReservation)),
});
export const CheckoutAuthorizationSchema = Schema.Struct({
  items: checkoutItems,
  promotion: Schema.NullOr(checkoutPromotion),
  maximumTotal: Schema.Int,
});

export const pricedCheckoutItems = Schema.Array(
  Schema.Struct({
    ...checkoutItem.fields,
    name: Schema.String,
    price: Schema.Int,
  }),
);

export const checkoutSubmission = {
  cartId: sdk.modelId({ model: cart }),
  submissionId: sdk.modelId({ model: cartSubmission }),
  items: sdk.primitives.json({ schema: checkoutItems }),
  promotion: sdk.primitives.json({ schema: checkoutPromotion, nullable: true }),
  maximumTotal: sdk.primitives.integer(),
};

export function validCheckoutItems(items: typeof checkoutItems.Type) {
  return (
    items.length > 0 &&
    new Set(items.map(item => item.cartItemId)).size === items.length &&
    new Set(items.map(item => item.productId)).size === items.length &&
    items.every(
      item => Number.isSafeInteger(item.quantity) && item.quantity > 0,
    )
  );
}
