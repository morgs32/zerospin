import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  CheckoutAuthorizationSchema,
  checkoutSubmission,
  validCheckoutItems,
} from '../../../checkoutSubmission';
import { cartV1 } from '../models/cart/CartV1';
import { cartItemV1 } from '../models/cartItem/CartItemV1';
import { cartSubmissionV1 } from '../models/cartSubmission/CartSubmissionV1';

export const checkoutV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('checkout'),
  version: 1,
  payload: {
    cartId: checkoutSubmission.cartId,
    submissionId: checkoutSubmission.submissionId,
    attempt: sdk.primitives.json({
      schema: Schema.Union([
        CheckoutAuthorizationSchema,
        Schema.Struct({ retryOf: Schema.NonEmptyString }),
      ]),
    }),
  },
  models: {
    cart: { model: cartV1, fields: ['promotion'] },
    cartItem: {
      model: cartItemV1,
      fields: ['cartId', 'productId', 'quantity'],
    },
    cartSubmission: {
      model: cartSubmissionV1,
      fields: ['cartId', 'batch', 'submissionFailureId'],
    },
  },
  operations: {
    deleteCartItem: cartItemV1.operations.delete,
    updateCartItem: cartItemV1.operations.update,
    createCartSubmission: cartSubmissionV1.operations.create,
    updateCartSubmission: cartSubmissionV1.operations.update,
  },
  result: Schema.Null,
  failures: {
    changed: sdk.ContractError.schema({ code: 'checkout-cart-changed' }),
    invalidCart: sdk.ContractError.schema({ code: 'checkout-cart-invalid' }),
    staleRetry: sdk.ContractError.schema({
      code: 'checkout-submission-retry-stale',
    }),
    selectionChanged: sdk.ContractError.schema({
      code: 'checkout-promotion-selection-changed',
    }),
  },
  program: Effect.fn('checkoutV1.program')(function* ({
    payload,
    db,
    failures,
    operations,
  }) {
    const { cartId, submissionId, attempt } = payload;
    const previous = yield* db.findFirst(cartSubmissionV1, {
      where: { id: { eq: submissionId } },
    });
    if ('retryOf' in attempt) {
      if (
        !previous?.batch ||
        previous.cartId !== cartId ||
        previous.submissionFailureId !== attempt.retryOf
      ) {
        return yield* failures.staleRetry.make({
          message: 'This checkout retry is no longer available.',
        });
      }
      // Consume this failure only if the extension records placement in the same transaction.
      yield* operations.updateCartSubmission({
        resourceId: submissionId,
        attributes: { submissionFailureId: null },
      });
      return null;
    }

    const { items, promotion, maximumTotal } = attempt;
    if (
      !validCheckoutItems(items) ||
      !Number.isSafeInteger(maximumTotal) ||
      maximumTotal < 0 ||
      previous
    ) {
      return yield* failures.invalidCart.make({
        message:
          'Checkout requires valid quantities and total and a new submission ID.',
      });
    }

    const cart = yield* db.findFirst(cartV1, {
      where: { id: { eq: cartId } },
      with: { items: true },
    });
    const cartChanged = () =>
      failures.changed.make({
        message:
          'Your cart changed. Review the current quantities before checking out.',
      });
    if (!cart) return yield* cartChanged();

    if (
      (cart.promotion?.promotion ?? null) !== (promotion?.promotion ?? null) ||
      (cart.promotion?.reservationId ?? null) !==
        (promotion?.reservationId ?? null)
    ) {
      return yield* failures.selectionChanged.make({
        message:
          'The cart promotion changed. Check the selection before checkout.',
      });
    }

    const editableItems = new Map(cart.items.map(item => [item.id, item]));
    const remainders = new Map<
      (typeof cartItemV1.table.codec.fields.id)['Type'],
      number
    >();
    for (const item of items) {
      const editable = editableItems.get(item.cartItemId);
      if (
        !editable ||
        editable.productId !== item.productId ||
        !Number.isSafeInteger(editable.quantity) ||
        editable.quantity < item.quantity
      ) {
        return yield* cartChanged();
      }
      remainders.set(editable.id, editable.quantity - item.quantity);
    }

    // Move just these units into the pending batch before recording placement.
    for (const [resourceId, quantity] of remainders) {
      if (quantity === 0) {
        yield* operations.deleteCartItem({ resourceId });
      } else {
        yield* operations.updateCartItem({
          resourceId,
          attributes: { quantity },
        });
      }
    }
    yield* operations.createCartSubmission({
      resourceId: submissionId,
      attributes: { cartId, batch: attempt, submissionFailureId: null },
    });
    return null;
  }),
});
