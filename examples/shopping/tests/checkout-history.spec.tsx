/// <reference types="vite/client" />
// @vitest-environment-options {"url":"https://shopping.zerospin.localhost/"}

import { webcrypto } from 'node:crypto';

import {
  SessionProvider,
  stageServiceSessionCommand,
  useMockServiceSession,
} from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';

import { CheckoutHistory } from '@/components/CheckoutHistory';
import { marketplaceSessionDefinition } from '@/zerospin/marketplaceSessionDefinition';

vi.mock('@zerospin/react', { spy: true });

it('shows synchronized decisions and stages checkout and payment retries on two offline devices', async () => {
  vi.stubGlobal('crypto', webcrypto);
  allowOnlyLocalSqliteWasm();
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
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
  const orderedItems = [{ ...line, name: 'T-shirt', price: 9000 }];
  const payments = [
    { state: 'pending', status: 'Payment pending.' },
    {
      state: 'reconciliation-required',
      status: 'Payment needs reconciliation.',
    },
    { state: 'declined', status: 'Payment declined.' },
    { state: 'paid', status: 'Payment received.' },
    { state: 'cancelled', status: 'Order cancelled.' },
  ] as const;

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
          ...payments.map(({ state }) => ({
            ...checkout,
            id: `chk_${state}` as const,
            submissionId: `csb_${state}` as const,
            decisionId: `cmd_${state}`,
            state:
              state === 'cancelled'
                ? ('cancelled' as const)
                : ('placed' as const),
            refusalReason:
              state === 'cancelled' ? ('promotion-unavailable' as const) : null,
            pricedItems: orderedItems,
            promotion: { promotion: 'half-off' as const, reservationId: null },
            subtotal: 9000,
            discount: 4500,
            total: 4500,
          })),
        ],
        order: payments.map(({ state }) => ({
          id: `ord_${state}` as const,
          modelName: 'order',
          version: 1,
          createdAt,
          updatedAt: createdAt,
          checkoutId: `chk_${state}` as const,
          userId: 'user_one',
          items: orderedItems,
          subtotal: 9000,
          discount: 4500,
          total: 4500,
          reservationId: null,
          paymentKey: `payment_${state}`,
          paymentState: state,
          declineId: state === 'declined' ? 'cmd_current_decline' : null,
          paymentEvidence:
            state === 'paid' || state === 'declined'
              ? {
                  key: `payment_${state}`,
                  state,
                  total: 4500,
                  reference: 'payment_reference',
                  evidence: 'provider_evidence',
                }
              : null,
          labelState: 'none',
          labelReference: null,
          trackingNumber: null,
          trackingStatus: null,
          trackingRefreshSequence: 0,
          trackingRefreshPending: false,
        })),
      },
    });
    return (
      <SessionProvider session={marketplace}>
        <CheckoutHistory />
      </SessionProvider>
    );
  }

  const firstDevice = document.createElement('div');
  const secondDevice = document.createElement('div');
  document.body.appendChild(firstDevice);
  document.body.appendChild(secondDevice);
  const roots = [createRoot(firstDevice), createRoot(secondDevice)];
  try {
    for (const root of roots) root.render(<Shopper />);
    await vi.waitFor(() => {
      const cards = [...firstDevice.querySelectorAll('[data-slot="card"]')];
      expect(cards).toHaveLength(6);
      const refused = cards.find(card =>
        card.textContent.includes('Checkout refused'),
      );
      expect(refused?.textContent).toContain('Authorized maximum $50.00');
      expect(refused?.textContent).toContain('Revised total $55.00');
      expect(refused?.textContent).toContain(
        'The current total exceeds your authorized maximum.',
      );
      expect(refused?.querySelector('form')).not.toBeNull();
      for (const { state, status } of payments) {
        const card = cards.find(card => card.textContent.includes(status));
        expect(card?.textContent).toContain('Order total $45.00');
        expect(card?.querySelector('button')?.textContent).toBe(
          state === 'declined'
            ? 'Retry payment'
            : state === 'cancelled'
              ? 'Authorize checkout'
              : undefined,
        );
        if (state === 'cancelled') {
          expect(card?.textContent).toContain('Checkout cancelled');
          expect(card?.textContent).toContain(
            'The selected promotion is unavailable.',
          );
          expect(card?.textContent).toContain('1 × T-shirt · $90.00 each');
          expect(card?.textContent).toContain('Total at cancellation $45.00');
        }
      }
    });

    for (const device of [firstDevice, secondDevice]) {
      const refused = await vi.waitFor(() => {
        const card = [...device.querySelectorAll('[data-slot="card"]')].find(
          entry => entry.textContent.includes('Checkout refused'),
        );
        expect(card).toBeDefined();
        return card!;
      });
      const form = refused.querySelector('form')!;
      const promotion = form.querySelector<HTMLElement>(
        '[role="radio"][aria-label="No promotion"]',
      )!;
      const maximum = form.querySelector<HTMLInputElement>(
        'input[name="maximumTotal"]',
      )!;
      expect(promotion.getAttribute('aria-checked')).toBe('false');
      expect(maximum.value).toBe('');
      maximum.value = '55.00';
      const submitCheckout = form.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      )!;
      expect(form.checkValidity()).toBe(false);
      promotion.click();
      await vi.waitFor(() => {
        expect(promotion.getAttribute('aria-checked')).toBe('true');
      });
      submitCheckout.click();
      await vi.waitFor(() => {
        expect(refused.textContent).toContain(
          'A checkout retry was queued on this device.',
        );
        expect(refused.textContent).toContain('Checkout refused');
        expect(refused.textContent).toContain('Revised total $55.00');
      });
    }

    for (const device of [firstDevice, secondDevice]) {
      const retry = [...device.querySelectorAll('button')].find(
        button => button.textContent === 'Retry payment',
      )!;
      retry.click();
      await vi.waitFor(() => {
        expect(device.textContent).toContain(
          'A payment retry was queued on this device.',
        );
        expect(device.textContent).toContain('Payment declined.');
        expect(retry.disabled).toBe(false);
      });
    }

    const staged = vi.mocked(stageServiceSessionCommand).mock;
    const submissions = staged.calls.map(([submission]) => submission);
    const retryCheckout = {
      session: expect.anything(),
      contractName: 'retryCheckout',
      payload: {
        checkoutId: 'chk_refused',
        retryOf: 'cmd_refused',
        authorizedTerms: { promotion: null, maximumTotal: 5_500 },
      },
    };
    const retryPayment = {
      session: expect.anything(),
      contractName: 'retryPayment',
      payload: { orderId: 'ord_declined', retryOf: 'cmd_current_decline' },
    };
    expect(submissions).toEqual([
      retryCheckout,
      retryCheckout,
      retryPayment,
      retryPayment,
    ]);
    expect(new Set(submissions.map(({ session }) => session)).size).toBe(2);
    const sessionIds = submissions.map(({ session }) => session.sessionId);
    expect(new Set(sessionIds).size).toBe(2);
    expect(staged.results.map(({ value }) => value)).toMatchObject(
      sessionIds.map((sessionId, index) => ({
        _tag: 'Success',
        success: { sessionId, sessionIndex: index < 2 ? 1 : 2 },
      })),
    );
  } finally {
    for (const root of roots) root.unmount();
    firstDevice.remove();
    secondDevice.remove();
    online.mockRestore();
    vi.unstubAllGlobals();
  }
});
