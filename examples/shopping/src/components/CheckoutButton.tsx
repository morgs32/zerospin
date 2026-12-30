import type { IInferModelRow } from '@zerospin/core/models/types';
import {
  makeAggregateSessionModelId,
  stageAggregateSessionCommand,
  useSession,
} from '@zerospin/react';

import { Button } from './ui/button';

import { formatPrice } from '@/lib/formatPrice';
import type { cartV1 } from '@/zerospin/aggregates/user/models/cart/CartV1';
import type { cartItemV1 } from '@/zerospin/aggregates/user/models/cartItem/CartItemV1';
import { cartSubmissionV1 } from '@/zerospin/aggregates/user/models/cartSubmission/CartSubmissionV1';
import { halfOffDiscount } from '@/zerospin/services/marketplace/promotionPolicy';
import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

interface ICheckoutButtonProps {
  cart:
    | (IInferModelRow<typeof cartV1> & {
        items: readonly IInferModelRow<typeof cartItemV1>[];
      })
    | undefined;
  subtotal: number;
}

export function CheckoutButton({ cart, subtotal }: ICheckoutButtonProps) {
  const session = useSession(shopperSessionDefinition);
  const maximumTotal =
    subtotal - (cart?.promotion ? halfOffDiscount(subtotal) : 0);
  const ready =
    !!cart?.items.length && Number.isSafeInteger(subtotal) && subtotal >= 0;

  return (
    <Button
      className="w-full"
      disabled={!ready}
      onClick={() => {
        if (!cart || !ready) return;
        stageAggregateSessionCommand({
          session,
          contractName: 'checkout',
          payload: {
            cartId: cart.id,
            submissionId: makeAggregateSessionModelId({
              session,
              model: cartSubmissionV1,
            }),
            attempt: {
              items: cart.items.map(({ id, productId, quantity }) => ({
                cartItemId: id,
                productId,
                quantity,
              })),
              promotion: cart.promotion,
              maximumTotal,
            },
          },
        });
      }}
    >
      {ready ? `Checkout up to ${formatPrice(maximumTotal)}` : 'Checkout'}
    </Button>
  );
}
