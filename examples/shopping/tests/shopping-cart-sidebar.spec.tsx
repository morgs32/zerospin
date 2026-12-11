// @vitest-environment-options {"url":"https://shopping.zerospin.localhost/"}

import { useEffect } from 'react';

import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  SessionProvider,
  SessionReady,
  stageAggregateSessionCommand,
  useMockAggregateSession,
  type useSession,
} from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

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
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    if (url.protocol !== 'file:' || !url.pathname.endsWith('/wa-sqlite.wasm')) {
      throw new Error(
        'Unexpected network access from the disconnected shopper',
      );
    }
    return new Response(await readFile(url), {
      headers: { 'Content-Type': 'application/wasm' },
    });
  });

  const ready =
    Promise.withResolvers<
      ReturnType<typeof useSession<typeof shopperSessionDefinition>>
    >();
  function Shopper() {
    const shopper = useMockAggregateSession(shopperSessionDefinition, {
      claims: { aggregateId: 'user_one', userId: 'user_one' },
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

    async function expectLine(quantity: number, subtotal: string) {
      await vi.waitFor(() => {
        expect(
          Array.from(
            content?.querySelectorAll('p') ?? [],
            line => line.textContent,
          ),
        ).toEqual(['T-shirt']);
        expect(content?.querySelector('span')?.textContent).toBe(
          String(quantity),
        );
        expect(footer?.querySelector('p')?.textContent).toBe(
          `Subtotal: ${subtotal}`,
        );
      });
    }
    const product = { id: 'prd_one', name: 'T-shirt', price: 2000 } as const;
    const first = stageAggregateSessionCommand({
      session,
      contractName: 'addToCart',
      payload: {
        newCartId: 'crt_one',
        newCartItemId: 'cit_one',
        product,
        quantity: 2,
      },
    });
    expect(first._tag).toBe('Success');
    await expectLine(2, '$40.00');

    const second = stageAggregateSessionCommand({
      session,
      contractName: 'addToCart',
      payload: {
        newCartId: 'crt_other',
        newCartItemId: 'cit_other',
        product,
        quantity: 3,
      },
    });
    expect(second._tag).toBe('Success');
    await expectLine(5, '$100.00');
  } finally {
    root.unmount();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
