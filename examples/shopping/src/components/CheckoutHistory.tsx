import { useId, useState } from 'react';

import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import {
  SessionReady,
  stageServiceSessionCommand,
  useLiveQuery,
  useSession,
} from '@zerospin/react';

import { OfflineBoundary } from './OfflineBoundary';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader } from './ui/card';
import { Input } from './ui/input';

import { formatPrice } from '@/lib/formatPrice';
import { marketplaceSessionDefinition } from '@/zerospin/marketplaceSessionDefinition';
import { checkoutV1 } from '@/zerospin/services/marketplace/models/checkout/CheckoutV1';
import type { orderV1 } from '@/zerospin/services/marketplace/models/order/OrderV1';
import { halfOffPromotion } from '@/zerospin/services/marketplace/promotionPolicy';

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
        {checkouts.map(checkout => {
          const mayRetry =
            checkout.state === 'refused' || checkout.state === 'cancelled';
          return (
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
                  {mayRetry && checkout.total !== null && (
                    <p className="font-medium">
                      {checkout.state === 'refused'
                        ? 'Revised total'
                        : 'Total at cancellation'}{' '}
                      {formatPrice(checkout.total)}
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
                  {mayRetry && (
                    <RetryCheckoutForm
                      key={checkout.decisionId}
                      checkout={checkout}
                    />
                  )}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const checkoutPromotionChoices = [
  { value: 'none', label: 'No promotion' },
  { value: halfOffPromotion, label: '50% promotion' },
];

function RetryCheckoutForm({
  checkout,
}: {
  checkout: Pick<typeof checkoutV1.table.codec.Type, 'id' | 'decisionId'>;
}) {
  const session = useSession(marketplaceSessionDefinition);
  const maximumTotalId = useId();
  const [feedback, setFeedback] = useState<'queued' | 'invalid-total' | null>(
    null,
  );

  return (
    <form
      className="space-y-3 border-t pt-3"
      onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const choice = data.get('promotion');
        if (choice !== 'none' && choice !== halfOffPromotion) return;

        const amount = data.get('maximumTotal');
        if (
          typeof amount !== 'string' ||
          !/^[0-9]+(?:\.[0-9]{1,2})?$/.test(amount)
        ) {
          setFeedback('invalid-total');
          return;
        }
        const [dollars, cents = '0'] = amount.split('.');
        const maximumTotal =
          Number(dollars) * 100 + Number(cents.padEnd(2, '0'));
        if (!Number.isSafeInteger(maximumTotal)) {
          setFeedback('invalid-total');
          return;
        }
        const staged = stageServiceSessionCommand({
          session,
          contractName: 'retryCheckout',
          payload: {
            checkoutId: checkout.id,
            retryOf: checkout.decisionId,
            authorizedTerms: {
              promotion: choice === 'none' ? null : choice,
              maximumTotal,
            },
          },
        });
        setFeedback(staged._tag === 'Success' ? 'queued' : null);
      }}
    >
      <fieldset className="space-y-2">
        <legend className="font-medium">Authorize another checkout</legend>
        <RadioGroup
          name="promotion"
          aria-label="Promotion choice"
          required
          className="flex flex-wrap gap-3"
        >
          {checkoutPromotionChoices.map(({ value, label }) => (
            <label key={value} className="flex items-center gap-1.5">
              <Radio.Root
                value={value}
                aria-label={label}
                className="border-input focus-visible:ring-ring grid size-4 place-items-center rounded-full border focus-visible:ring-2"
              >
                <Radio.Indicator className="bg-primary size-2 rounded-full" />
              </Radio.Root>
              {label}
            </label>
          ))}
        </RadioGroup>
        <div className="max-w-48 space-y-1">
          <label htmlFor={maximumTotalId}>New maximum total (USD)</label>
          <Input
            type="text"
            id={maximumTotalId}
            name="maximumTotal"
            inputMode="decimal"
            pattern="[0-9]+([.][0-9]{1,2})?"
            required
            aria-invalid={feedback === 'invalid-total' || undefined}
            onChange={() => {
              if (feedback === 'invalid-total') setFeedback(null);
            }}
          />
        </div>
      </fieldset>
      <Button type="submit" variant="outline" size="sm">
        Authorize checkout
      </Button>
      {feedback === 'invalid-total' && (
        <p role="alert">Enter a valid amount in dollars and cents.</p>
      )}
      {feedback === 'queued' && (
        <output className="block">
          A checkout retry was queued on this device.
        </output>
      )}
    </form>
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
