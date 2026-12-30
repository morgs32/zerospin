/// <reference types="vite/client" />
// @vitest-environment-options {"url":"https://shopping.zerospin.localhost/"}

import { webcrypto } from 'node:crypto';

import { SessionProvider, useMockServiceSession } from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';

import { CheckoutHistory } from '@/components/CheckoutHistory';
import { marketplaceSessionDefinition } from '@/zerospin/marketplaceSessionDefinition';

it('shows synchronized refusals and unpaid orders without a cart or reservation', async () => {
  vi.stubGlobal('crypto', webcrypto);
  allowOnlyLocalSqliteWasm();
  const createdAt = new Date('2026-12-30T14:00:00Z');
  const line = {
    cartItemId: 'cit_one',
    productId: 'prd_one',
    quantity: 1,
  } as const;
  const checkout = {
    modelName: 'checkout',
    version: 1,
    createdAt,
    updatedAt: createdAt,
    userId: 'user_one',
    cartId: 'crt_one',
    items: [line],
    promotion: null,
    maximumTotal: 5000,
    discount: 0,
  } as const;
  const orderedItems = [{ ...line, name: 'T-shirt', price: 4500 }];

  function Shopper() {
    const marketplace = useMockServiceSession(marketplaceSessionDefinition, {
      identity: { userId: 'user_one' },
      resources: {
        checkout: [
          {
            ...checkout,
            id: 'chk_refused',
            submissionId: 'csb_refused',
            decisionId: 'cmd_refused',
            state: 'refused',
            refusalReason: 'maximum-total-exceeded',
            pricedItems: [{ ...line, name: 'T-shirt', price: 5500 }],
            subtotal: 5500,
            total: 5500,
          },
          {
            ...checkout,
            id: 'chk_placed',
            submissionId: 'csb_placed',
            decisionId: 'cmd_placed',
            state: 'placed',
            refusalReason: null,
            pricedItems: orderedItems,
            subtotal: 4500,
            total: 4500,
          },
        ],
        order: [
          {
            id: 'ord_one',
            modelName: 'order',
            version: 1,
            createdAt,
            updatedAt: createdAt,
            checkoutId: 'chk_placed',
            userId: 'user_one',
            items: orderedItems,
            subtotal: 4500,
            discount: 0,
            total: 4500,
            reservationId: null,
            paymentKey: 'payment_one',
            paymentState: 'pending',
          },
        ],
      },
    });
    return (
      <SessionProvider session={marketplace}>
        <CheckoutHistory />
      </SessionProvider>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    root.render(<Shopper />);
    await vi.waitFor(() => {
      const cards = [...container.querySelectorAll('[data-slot="card"]')];
      expect(cards).toHaveLength(2);
      const refused = cards.find(card =>
        card.textContent.includes('Checkout refused'),
      );
      expect(refused?.textContent).toContain('Authorized maximum $50.00');
      expect(refused?.textContent).toContain('Revised total $55.00');
      expect(refused?.textContent).toContain(
        'The current total exceeds your authorized maximum.',
      );
      const placed = cards.find(card =>
        card.textContent.includes('Order placed'),
      );
      expect(placed?.textContent).toContain('Order total $45.00');
      expect(placed?.textContent).toContain('Payment pending.');
    });
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});
