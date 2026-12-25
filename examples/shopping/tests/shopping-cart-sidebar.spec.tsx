// @vitest-environment-options {"url":"https://shopping.zerospin.localhost/"}

import { useEffect } from 'react';

import { webcrypto } from 'node:crypto';

import {
  SessionProvider,
  SessionReady,
  stageAggregateSessionCommand,
  useMockAggregateSession,
  type useSession,
} from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';

import { ShoppingCartSidebar } from '@/components/ShoppingCartSidebar';
import { SidebarProvider } from '@/components/ui/sidebar';
import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

// The cart starts without a promotion. Its connected Service session is never needed.
vi.mock('@/zerospin/applicationLayer', async () => ({
  applicationLayer: (await import('effect/Layer')).empty,
}));

it('renders both staged additions before the User Aggregate executes either command', async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('matchMedia', () => new EventTarget());
  allowOnlyLocalSqliteWasm();

  const ready =
    Promise.withResolvers<
      ReturnType<typeof useSession<typeof shopperSessionDefinition>>
    >();
  function Shopper() {
    const shopper = useMockAggregateSession(shopperSessionDefinition, {
      claims: {
        aggregateId: 'user_one',
        identity: { userId: 'user_one' },
        claims: {},
        projection: {},
        identityBindings: {},
      },
    });
    useEffect(() => {
      if (shopper.session) ready.resolve(shopper.session);
      if (shopper.error) ready.reject(shopper.error);
    }, [shopper]);
    return (
      <SessionProvider session={shopper}>
        <SessionReady definition={shopperSessionDefinition}>
          <SidebarProvider>
            <ShoppingCartSidebar />
          </SidebarProvider>
        </SessionReady>
      </SessionProvider>
    );
  }

  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    root.render(<Shopper />);
    const session = await ready.promise;
    const content = container.querySelector('[data-sidebar="content"]');
    const footer = container.querySelector('[data-sidebar="footer"]');
    expect(content?.textContent).toBe(
      'Your cart is empty. Add products from the catalog.',
    );

    const product = { id: 'prd_one', name: 'T-shirt', price: 2000 } as const;
    for (const { id, quantity, count, subtotal } of [
      { id: 'one', quantity: 2, count: '2', subtotal: '$40.00' },
      { id: 'other', quantity: 3, count: '5', subtotal: '$100.00' },
    ]) {
      const staged = stageAggregateSessionCommand({
        session,
        contractName: 'addToCart',
        payload: {
          newCartId: `crt_${id}`,
          newCartItemId: `cit_${id}`,
          product,
          quantity,
        },
      });
      expect(staged._tag).toBe('Success');
      await vi.waitFor(() => {
        expect(
          Array.from(
            content?.querySelectorAll('p') ?? [],
            line => line.textContent,
          ),
        ).toEqual(['T-shirt']);
        expect(content?.querySelector('span')?.textContent).toBe(count);
        expect(footer?.querySelector('p')?.textContent).toBe(
          `Subtotal: ${subtotal}`,
        );
      });
    }
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});
