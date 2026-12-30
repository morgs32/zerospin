import {
  stageAggregateSessionCommand,
  useLiveQuery,
  useSession,
} from '@zerospin/react';

import { CartItemQuantityControls } from './CartItemQuantityControls';
import { CheckoutButton } from './CheckoutButton';
import { PromotionControls } from './PromotionControls';
import { Button } from './ui/button';

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from '@/components/ui/sidebar';
import { formatPrice } from '@/lib/formatPrice';
import { cartV1 } from '@/zerospin/aggregates/user/models/cart/CartV1';
import { cartSubmissionV1 } from '@/zerospin/aggregates/user/models/cartSubmission/CartSubmissionV1';
import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

export function ShoppingCartSidebar() {
  const shopperSession = useSession(shopperSessionDefinition);
  const { data: cart } = useLiveQuery({
    session: shopperSession,
    query: db => db.findFirst(cartV1, { with: { items: true } }),
  });
  const { data: submissions } = useLiveQuery({
    session: shopperSession,
    query: db =>
      db.findMany(cartSubmissionV1, {
        columns: {
          id: true,
          cartId: true,
          batch: true,
          submissionFailureId: true,
        },
        where: { batch: { isNotNull: true } },
      }),
  });

  const awaitingCount = submissions.filter(
    submission => submission.submissionFailureId === null,
  ).length;
  const cartItems = cart?.items ?? [];
  const subtotal = cartItems.reduce(
    (total, item) => total + item.price * item.quantity,
    0,
  );

  return (
    <Sidebar side="right" collapsible="offcanvas">
      <SidebarHeader className="gap-2 border-b border-sidebar-border p-4">
        <span className="text-lg font-semibold">Cart</span>
        <span className="text-muted-foreground text-xs leading-snug">
          Review and update your cart (demo).
        </span>
      </SidebarHeader>
      <SidebarContent className="min-w-0 overflow-y-auto">
        <div className="flex min-w-0 flex-col gap-2 p-3">
          {cartItems.length === 0 ? (
            <p className="text-muted-foreground py-8 text-center text-sm leading-relaxed">
              Your cart is empty. Add products from the catalog.
            </p>
          ) : (
            <div className="space-y-2">
              {cartItems.map(cartItem => (
                <div
                  key={cartItem.id}
                  className="bg-background flex min-w-0 flex-col gap-2 rounded-md border border-sidebar-border/40 p-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{cartItem.name}</p>
                  </div>
                  <CartItemQuantityControls
                    quantity={cartItem.quantity}
                    cartItemId={cartItem.id}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        {submissions.map(({ id, cartId, batch, submissionFailureId }) => {
          if (batch === null || submissionFailureId === null) return null;
          const quantity = batch.items.reduce(
            (sum, item) => sum + item.quantity,
            0,
          );
          return (
            <div key={id} className="mx-3 space-y-2 rounded-md border p-3">
              <p className="text-sm font-medium">
                Marketplace didn’t record this checkout.
              </p>
              <p className="text-muted-foreground text-xs">
                {quantity} {quantity === 1 ? 'item' : 'items'} · Up to{' '}
                {formatPrice(batch.maximumTotal)}
                {batch.promotion ? ' with the 50% promotion' : ''}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  stageAggregateSessionCommand({
                    session: shopperSession,
                    contractName: 'checkout',
                    payload: {
                      cartId,
                      submissionId: id,
                      attempt: { retryOf: submissionFailureId },
                    },
                  })
                }
              >
                Retry checkout
              </Button>
            </div>
          );
        })}
      </SidebarContent>
      <SidebarFooter className="shrink-0 border-t border-sidebar-border p-4">
        {cartItems.length > 0 ? (
          <p className="text-right text-base font-semibold tabular-nums">
            Subtotal: {formatPrice(subtotal)}
          </p>
        ) : null}
        {cart && <PromotionControls cart={cart} />}
        <CheckoutButton cart={cart} subtotal={subtotal} />
        {awaitingCount > 0 ? (
          <output className="text-sm">
            {awaitingCount === 1
              ? 'Checkout awaiting Marketplace.'
              : `${awaitingCount} checkouts awaiting Marketplace.`}
          </output>
        ) : null}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
