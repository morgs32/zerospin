// @vitest-environment-options {"url":"https://shopping.zerospin.localhost/"}

import { webcrypto } from 'node:crypto';

import { makeMockAggregateSession } from '@zerospin/browser/makeMockAggregateSession';
import type {
  ISubmission,
  ISubmissionRequest,
} from '@zerospin/core/submission/types';
import { ZerospinDevtools } from '@zerospin/devtools/ZerospinDevtools';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';

import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

it('reads local checkout submissions only while the DevTools tab is visible', async () => {
  vi.stubGlobal('crypto', webcrypto);
  allowOnlyLocalSqliteWasm();
  const session = makeMockAggregateSession({
    definition: shopperSessionDefinition,
    aggregateId: 'user_one',
    identity: { userId: 'user_one' },
  });
  const root = createRoot(document.createElement('div'));
  const registry = zerospinDevtoolsStore.getState();
  try {
    await session.initialize();
    const { sessionId } = session;
    if (!sessionId) throw new Error('Shopper Session did not initialize');
    const checkout: ISubmission = {
      id: null,
      commandName: 'checkout',
      contractVersion: 1,
      payload: {
        cartId: 'crt_one',
        submissionId: 'csb_two',
        attempt: JSON.stringify({
          items: [{ cartItemId: 'cit_one', productId: 'prd_one', quantity: 1 }],
          promotion: null,
          maximumTotal: 2001,
        }),
      },
      actorName: 'user',
      actorVersion: 1,
      pushIndex: 51,
      sessionId,
      sessionIndex: 2,
      stagingOutcome: { result: null, completedAt: new Date(100) },
      outcome: null,
    };
    const failure = {
      _tag: 'ZerospinError',
      code: 'checkout-cart-changed',
      message:
        'Your cart changed. Review the current quantities before checking out.',
      status: null,
      extra: null,
    } as const;
    let head = checkout;
    const readSubmissions = vi.fn(
      async ({ beforePushIndex }: ISubmissionRequest) => {
        if (beforePushIndex === 2) {
          return [
            {
              ...checkout,
              pushIndex: 1,
              sessionIndex: 1,
              id: 'cmd_old_checkout',
              outcome: {
                _tag: 'Success' as const,
                success: null,
                finalizedAt: new Date(50),
              },
            },
          ];
        }
        return [
          head,
          ...Array.from({ length: 49 }, (_, index) => ({
            ...checkout,
            pushIndex: 50 - index,
            sessionIndex: 50 - index,
          })),
        ];
      },
    );
    registry.addAggregateSession({
      sessionId,
      session: { ...session, readSubmissions },
    });
    root.render(<ZerospinDevtools config={{ defaultOpen: true }} />);
    const findLink = (name: string) =>
      Array.from(document.links).find(link => link.textContent === name);
    await vi.waitFor(() => expect(findLink('Commands')).toBeDefined());
    expect(readSubmissions).not.toHaveBeenCalled();
    findLink('Submissions')!.click();
    await vi.waitFor(() => expect(readSubmissions).toHaveBeenCalledTimes(1));
    const panel = document.querySelector('section[aria-label="Submissions"]')!;
    const summary = panel.querySelector('summary')!;
    expect(summary.textContent).toContain('Pending');
    summary.click();
    await vi.waitFor(() =>
      expect(panel.querySelector('pre')?.textContent).toContain('csb_two'),
    );

    head = {
      ...checkout,
      id: 'cmd_checkout',
      aggregateIndex: 2,
      outcome: { _tag: 'Failure', failure, finalizedAt: new Date(200) },
    };
    session.store
      .getState()
      .initialized!.db.$client.flushTableChanges(new Set(['commands']));
    await vi.waitFor(() =>
      expect(summary.textContent).toContain('Execution failed'),
    );
    expect(panel.querySelector('details')?.open).toBe(true);
    expect(panel.querySelector('pre')?.textContent).toContain(
      'checkout-cart-changed',
    );
    panel.querySelector('button')!.click();
    await vi.waitFor(() => {
      expect(readSubmissions).toHaveBeenLastCalledWith({
        limit: 50,
        beforePushIndex: 2,
      });
      expect(panel.querySelector('summary')?.textContent).toContain(
        'Succeeded',
      );
    });

    document
      .querySelector<HTMLButtonElement>(
        '[aria-label="Close Zerospin DevTools"]',
      )!
      .click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('section[aria-label="Submissions"]'),
      ).toBeNull(),
    );
    const closedReads = readSubmissions.mock.calls.length;
    session.store
      .getState()
      .initialized!.db.$client.flushTableChanges(new Set(['commands']));
    expect(readSubmissions).toHaveBeenCalledTimes(closedReads);
    document
      .querySelector<HTMLButtonElement>(
        '[aria-label="Open Zerospin DevTools"]',
      )!
      .click();
    await vi.waitFor(() =>
      expect(readSubmissions).toHaveBeenCalledTimes(closedReads + 1),
    );
    findLink('Commands')!.click();
    await vi.waitFor(() =>
      expect(
        document.querySelector('section[aria-label="Submissions"]'),
      ).toBeNull(),
    );
  } finally {
    root.unmount();
    if (session.sessionId) registry.removeAggregateSession(session.sessionId);
    await session.dispose();
    vi.unstubAllGlobals();
  }
});
