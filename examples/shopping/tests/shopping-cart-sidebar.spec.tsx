/// <reference types="vite/client" />
// @vitest-environment-options {"url":"https://shopping.zerospin.localhost/"}

import { useEffect } from 'react';

import { webcrypto } from 'node:crypto';

import {
  SessionProvider,
  SessionReady,
  stageAggregateSessionCommand,
  useMockAggregateSession,
  useMockServiceSession,
  type useSession,
} from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';

import { ShoppingCartSidebar } from '@/components/ShoppingCartSidebar';
import { SidebarProvider } from '@/components/ui/sidebar';
import { marketplaceSessionDefinition } from '@/zerospin/marketplaceSessionDefinition';
import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

it('stages checkout at the displayed ceiling and keeps extras editable offline', async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('matchMedia', () => new EventTarget());
  allowOnlyLocalSqliteWasm();

  const ready =
    Promise.withResolvers<
      ReturnType<typeof useSession<typeof shopperSessionDefinition>>
    >();
  function Shopper() {
    const shopper = useMockAggregateSession(shopperSessionDefinition, {
      aggregateId: 'user_one',
      identity: { userId: 'user_one' },
    });
    const marketplace = useMockServiceSession(marketplaceSessionDefinition, {
      identity: { userId: 'user_one' },
    });
    useEffect(() => {
      if (shopper.session) ready.resolve(shopper.session);
      if (shopper.error) ready.reject(shopper.error);
    }, [shopper]);
    return (
      <SessionProvider session={shopper}>
        <SessionProvider session={marketplace}>
          <SessionReady definition={shopperSessionDefinition}>
            <SidebarProvider>
              <ShoppingCartSidebar />
            </SidebarProvider>
          </SessionReady>
        </SessionProvider>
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

    const product = { id: 'prd_one', name: 'T-shirt', price: 2001 } as const;
    for (const { id, quantity, count, subtotal } of [
      { id: 'one', quantity: 2, count: '2', subtotal: '$40.02' },
      { id: 'other', quantity: 3, count: '5', subtotal: '$100.05' },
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
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find(
        element => element.textContent === label,
      );
    const apply = button('Apply promotion');
    if (!apply) expect.fail('Expected a promotion action');
    expect(apply.disabled).toBe(false);
    apply.click();
    await vi.waitFor(() => {
      expect(footer?.textContent).toContain('Promotion reservation pending.');
      expect(button('Remove promotion')).toBeDefined();
    });

    const checkout = button('Checkout up to $50.03');
    if (!checkout) {
      expect.fail('Expected a checkout action at the displayed total');
    }
    expect(checkout.disabled).toBe(false);
    checkout.click();
    await vi.waitFor(() => {
      expect(content?.textContent).toContain('Your cart is empty.');
      expect(footer?.textContent).toContain('Checkout awaiting Marketplace.');
    });

    expect(
      stageAggregateSessionCommand({
        session,
        contractName: 'addToCart',
        payload: {
          newCartId: 'crt_extra',
          newCartItemId: 'cit_extra',
          product,
          quantity: 1,
        },
      })._tag,
    ).toBe('Success');
    await vi.waitFor(() => {
      expect(content?.querySelector('span')?.textContent).toBe('1');
      expect(footer?.textContent).toContain('Checkout awaiting Marketplace.');
      expect(button('Checkout up to $10.01')?.disabled).toBe(false);
    });

    button('Remove promotion')?.click();
    await vi.waitFor(() => {
      expect(footer?.textContent).not.toContain(
        'Promotion reservation pending.',
      );
      expect(footer?.textContent).toContain('Promotion removal pending.');
      expect(button('Apply promotion')).toBeDefined();
    });
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});

it('lets two offline devices stage a retry for the same failed submission', async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('matchMedia', () => new EventTarget());
  allowOnlyLocalSqliteWasm();

  function ShopperWithFailedCheckout() {
    const shopper = useMockAggregateSession(shopperSessionDefinition, {
      aggregateId: 'user_one',
      identity: { userId: 'user_one' },
      resources: {
        cartSubmission: [
          {
            modelName: 'cartSubmission',
            version: 1,
            id: 'csb_failed',
            cartId: 'crt_one',
            createdAt: new Date(0),
            updatedAt: new Date(0),
            batch: {
              items: [
                { cartItemId: 'cit_one', productId: 'prd_one', quantity: 2 },
              ],
              promotion: null,
              maximumTotal: 4002,
            },
            submissionFailureId: 'cmd_failure',
          },
        ],
      },
    });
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

  const devices = [0, 1].map(() => {
    const container = document.createElement('div');
    const root = createRoot(container);
    return {
      container,
      root,
      retry: () =>
        [...container.querySelectorAll('button')].find(
          button => button.textContent === 'Retry checkout',
        ),
    };
  });
  try {
    for (const { root } of devices) root.render(<ShopperWithFailedCheckout />);
    for (const { retry, container } of devices) {
      await vi.waitFor(() => expect(retry()?.disabled).toBe(false));
      expect(container.textContent).toContain('2 items · Up to $40.02');
      expect(container.textContent).not.toContain('awaiting Marketplace');
      retry()?.click();
      await vi.waitFor(() => {
        expect(retry()).toBeUndefined();
        expect(container.textContent).toContain(
          'Checkout awaiting Marketplace.',
        );
      });
    }
  } finally {
    for (const { root } of devices) root.unmount();
    vi.unstubAllGlobals();
  }
});
