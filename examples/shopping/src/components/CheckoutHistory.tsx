import { useState } from 'react';

import {
  SessionReady,
  stageServiceSessionCommand,
  useLiveQuery,
  useSession,
} from '@zerospin/react';

import { OfflineBoundary } from './OfflineBoundary';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader } from './ui/card';

import { formatPrice } from '@/lib/formatPrice';
import { marketplaceSessionDefinition } from '@/zerospin/marketplaceSessionDefinition';
import { checkoutV1 } from '@/zerospin/services/marketplace/models/checkout/CheckoutV1';
import type { orderV1 } from '@/zerospin/services/marketplace/models/order/OrderV1';

const checkoutHeadings = {
  refused: 'Checkout refused',
  placed: 'Order placed',
  cancelled: 'Checkout cancelled',
};

const paymentMessages = {
  pending: 'Payment pending.',
  'reconciliation-required': 'Payment needs reconciliation.',
  declined: 'Payment declined.',
  paid: 'Payment received.',
  cancelled: 'Order cancelled.',
};

const refusalMessages = {
  'invalid-submission': 'Marketplace could not use the submitted cart.',
  'product-unavailable': 'An item is no longer available.',
  'invalid-item-price': 'The current price of an item is unavailable.',
  'invalid-total': 'Marketplace could not calculate a current total.',
  'promotion-unavailable': 'The selected promotion is unavailable.',
  'maximum-total-exceeded':
    'The current total exceeds your authorized maximum.',
};

export function CheckoutHistory() {
  return (
    <OfflineBoundary
      unavailable={<output>Checkout history isn’t available offline.</output>}
    >
      <SessionReady definition={marketplaceSessionDefinition}>
        <ObservedCheckoutHistory />
      </SessionReady>
    </OfflineBoundary>
  );
}

function ObservedCheckoutHistory() {
  const session = useSession(marketplaceSessionDefinition);
  const { data: checkouts } = useLiveQuery({
    session,
    query: db =>
      db.findMany(checkoutV1, {
        orderBy: { createdAt: 'desc' },
        with: { orders: true },
      }),
  });

  if (checkouts.length === 0) return null;

  return (
    <section aria-labelledby="checkout-history" className="space-y-3">
      <h2 id="checkout-history" className="text-lg font-semibold">
        Checkout history
      </h2>
      <ul className="space-y-3">
        {checkouts.map(checkout => (
          <li key={checkout.id}>
            <Card className="gap-3 py-4">
              <CardHeader className="gap-1">
                <h3 className="font-semibold">
                  {checkoutHeadings[checkout.state]}
                </h3>
                <time
                  dateTime={checkout.createdAt.toISOString()}
                  className="text-muted-foreground text-sm"
                >
                  {checkout.createdAt.toLocaleString()}
                </time>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {checkout.refusalReason && (
                  <p>{refusalMessages[checkout.refusalReason]}</p>
                )}
                <ul>
                  {checkout.items.map(item => {
                    const priced = checkout.pricedItems.find(
                      line => line.cartItemId === item.cartItemId,
                    );
                    return (
                      <li key={item.cartItemId}>
                        {item.quantity} × {priced?.name ?? item.productId}
                        {priced && ` · ${formatPrice(priced.price)} each`}
                      </li>
                    );
                  })}
                </ul>
                <p>
                  Authorized maximum {formatPrice(checkout.maximumTotal)}
                  {checkout.promotion
                    ? ' with the 50% promotion'
                    : ' without a promotion'}
                </p>
                {checkout.subtotal !== null && checkout.discount !== null && (
                  <p>
                    Subtotal {formatPrice(checkout.subtotal)} · Discount{' '}
                    {formatPrice(checkout.discount)}
                  </p>
                )}
                {checkout.state === 'refused' && checkout.total !== null && (
                  <p className="font-medium">
                    Revised total {formatPrice(checkout.total)}
                  </p>
                )}
                {checkout.orders.map(order => (
                  <div key={order.id}>
                    <p className="font-medium">
                      Order total {formatPrice(order.total)}
                    </p>
                    <p>{paymentMessages[order.paymentState]}</p>
                    {order.paymentState === 'declined' && order.declineId && (
                      <RetryPaymentButton
                        key={order.declineId}
                        orderId={order.id}
                        declineId={order.declineId}
                      />
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RetryPaymentButton(props: {
  orderId: typeof orderV1.table.codec.Type.id;
  declineId: string;
}) {
  const { orderId, declineId } = props;
  const session = useSession(marketplaceSessionDefinition);
  const [queued, setQueued] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          const staged = stageServiceSessionCommand({
            session,
            contractName: 'retryPayment',
            payload: { orderId, retryOf: declineId },
          });
          setQueued(staged._tag === 'Success');
        }}
      >
        Retry payment
      </Button>
      {queued && (
        <output className="mt-1 block">
          A payment retry was queued on this device.
        </output>
      )}
    </>
  );
}
