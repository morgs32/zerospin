// @vitest-environment-options {"url":"https://shopping.zerospin.localhost/"}

import { webcrypto } from 'node:crypto';

import { decodeHistoryRequest } from '@zerospin/browser/commandHistory/decodeHistoryRequest';
import { makeAggregateCommandHistory } from '@zerospin/browser/commandHistory/makeAggregateCommandHistory';
import type { IHistoryConnection } from '@zerospin/browser/commandHistory/types';
import { makeMockAggregateSession } from '@zerospin/browser/makeMockAggregateSession';
import type {
  ICommandHistory,
  ICommandHistoryEntry,
  ICommandHistorySnapshot,
} from '@zerospin/core/commandHistory/types';
import { ZerospinDevtools } from '@zerospin/devtools/ZerospinDevtools';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { stageAggregateSessionCommand } from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';

import { shopperSessionDefinition } from '@/zerospin/shopperSessionDefinition';

it('observes private checkout history only while its DevTools tab is visible', async () => {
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
    const checkout: ICommandHistoryEntry = {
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
      actorCommandIndex: null,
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
    const listeners = new Set<() => void>();
    let snapshot: ICommandHistorySnapshot = {
      data: [checkout],
      hasOlder: true,
      loading: false,
      error: null,
    };
    const commandHistory: ICommandHistory = {
      open: () => ({
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        loadOlder() {
          snapshot = {
            ...snapshot,
            hasOlder: false,
            data: [
              ...snapshot.data,
              {
                ...checkout,
                id: 'cmd_direct',
                actorCommandIndex: 1,
                sessionId: null,
                sessionIndex: null,
                stagingOutcome: null,
                outcome: {
                  phase: 'execution',
                  _tag: 'Success',
                  success: null,
                  finalizedAt: new Date(50),
                },
              },
            ],
          };
          for (const notify of listeners) notify();
        },
      }),
    };
    registry.addAggregateSession({
      sessionId,
      session: { ...session, commandHistory },
    });
    root.render(<ZerospinDevtools config={{ defaultOpen: true }} />);
    const findLink = (name: string) =>
      Array.from(document.links).find(link => link.textContent === name);
    await vi.waitFor(() => expect(findLink('Commands')).toBeDefined());
    expect(listeners.size).toBe(0);
    findLink('Command History')!.click();
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    const panel = document.querySelector(
      'section[aria-label="Command History"]',
    )!;
    const summary = panel.querySelector('summary')!;
    expect(summary.textContent).toContain('Pending');
    summary.click();
    await vi.waitFor(() =>
      expect(panel.querySelector('pre')?.textContent).toContain('csb_two'),
    );

    snapshot = {
      ...snapshot,
      data: [
        {
          ...checkout,
          id: 'cmd_checkout',
          actorCommandIndex: 2,
          outcome: {
            phase: 'execution',
            _tag: 'Failure',
            failure,
            finalizedAt: new Date(200),
          },
        },
      ],
    };
    for (const notify of listeners) notify();
    await vi.waitFor(() =>
      expect(summary.textContent).toContain('Execution failed'),
    );
    expect(panel.querySelector('details')?.open).toBe(true);
    expect(panel.querySelector('pre')?.textContent).toContain(
      'checkout-cart-changed',
    );
    panel.querySelector('button')!.click();
    await vi.waitFor(() =>
      expect(panel.querySelectorAll('summary')[1]?.textContent).toContain(
        'Direct',
      ),
    );
    expect(panel.querySelector('button')).toBeNull();

    document
      .querySelector<HTMLButtonElement>(
        '[aria-label="Close Zerospin DevTools"]',
      )!
      .click();
    await vi.waitFor(() => expect(listeners.size).toBe(0));
    document
      .querySelector<HTMLButtonElement>(
        '[aria-label="Open Zerospin DevTools"]',
      )!
      .click();
    await vi.waitFor(() => expect(listeners.size).toBe(1));
    findLink('Commands')!.click();
    await vi.waitFor(() => expect(listeners.size).toBe(0));
  } finally {
    root.unmount();
    if (session.sessionId) registry.removeAggregateSession(session.sessionId);
    await session.dispose();
    vi.unstubAllGlobals();
  }
});

it.each([
  { request: { limit: 0 }, cached: false },
  { request: { limit: 101 }, cached: false },
  { request: { limit: 1, beforeActorCommandIndex: 0 }, cached: false },
  { request: { limit: 1, identity: 'other' }, cached: false },
  { request: { limit: 1 }, cached: 'false' },
])(
  'maps malformed history RPC input $request and cache flag $cached',
  async ({ request, cached }) => {
    await expect(decodeHistoryRequest(request, cached)).rejects.toMatchObject({
      code: 'actor-command-page-invalid',
    });
  },
);

it.each([
  'on the first page',
  'behind the first page',
  'during reconciliation',
])(
  'reconciles a submission %s and pages from the requested cursor',
  async placement => {
    vi.stubGlobal('crypto', webcrypto);
    allowOnlyLocalSqliteWasm();
    const session = makeMockAggregateSession({
      definition: shopperSessionDefinition,
      aggregateId: 'user_one',
      identity: { userId: 'user_one' },
    });
    const rows: ICommandHistoryEntry[] = [];
    const scanning = Promise.withResolvers<void>();
    const resumeScan = Promise.withResolvers<void>();
    const connection: IHistoryConnection = {
      readHistorySubmissions: async () => [],
      async readHistoryPage({ limit, beforeActorCommandIndex }, cached) {
        if (cached) return null;
        if (placement !== 'on the first page' && beforeActorCommandIndex) {
          scanning.resolve();
          await resumeScan.promise;
        }
        const matches = rows.filter(
          row => row.actorCommandIndex! < (beforeActorCommandIndex ?? Infinity),
        );
        return {
          commands: matches.slice(0, limit),
          hasOlder: matches.length > limit,
        };
      },
    };
    const reader = makeAggregateCommandHistory(session, () => connection).open({
      limit: 1,
    });
    const stop = reader.subscribe(() => {});
    try {
      await session.initialize();
      const payload = {
        newCartId: 'crt_one' as const,
        newCartItemId: 'cit_one' as const,
        product: { id: 'prd_one', name: 'T-shirt', price: 2000 } as const,
        quantity: 2,
      };
      expect(
        stageAggregateSessionCommand({
          session,
          contractName: 'addToCart',
          payload,
        })._tag,
      ).toBe('Success');
      const [pending] = reader.getSnapshot().data;
      expect(pending).toMatchObject({
        sessionId: session.sessionId,
        sessionIndex: 1,
        payload: { ...payload, product: JSON.stringify(payload.product) },
        outcome: null,
        stagingOutcome: { completedAt: expect.any(Date) },
      });
      const initialized = session.store.getState().initialized!;
      const transitions: number[] = [];
      const observe = reader.subscribe(() =>
        transitions.push(reader.getSnapshot().data.length),
      );
      session.store.setState({ initialized: { ...initialized } });
      expect(transitions).not.toContain(0);
      observe();
      const skipped = placement !== 'on the first page';
      const direct: ICommandHistoryEntry = {
        ...pending!,
        id: 'cmd_direct',
        sessionId: null,
        sessionIndex: null,
        stagingOutcome: null,
        actorCommandIndex: 1,
        aggregateIndex: 4,
        outcome: {
          phase: 'execution',
          _tag: 'Success',
          success: null,
          finalizedAt: new Date(100),
        },
      };
      const execution = {
        ...direct,
        id: 'cmd_session',
        sessionId: session.sessionId,
        sessionIndex: 1,
        actorCommandIndex: 3,
        aggregateIndex: 7,
      } as const;
      rows.push(
        execution,
        { ...direct, actorCommandIndex: 2 },
        { ...direct, id: 'cmd_oldest', aggregateIndex: 1 },
      );
      if (skipped) {
        rows.unshift({
          ...direct,
          id: 'cmd_new',
          actorCommandIndex: 4,
          aggregateIndex: 9,
        });
      }
      window.dispatchEvent(new Event('online'));
      if (skipped) {
        await scanning.promise;
        expect(reader.getSnapshot().data.map(row => row.id)).toEqual([
          null,
          'cmd_new',
        ]);
        if (placement === 'during reconciliation') reader.loadOlder();
        resumeScan.resolve();
      }
      await vi.waitFor(() =>
        expect(reader.getSnapshot().data.map(row => row.id)).toEqual(
          placement === 'during reconciliation'
            ? ['cmd_new', 'cmd_session']
            : [skipped ? 'cmd_new' : 'cmd_session'],
        ),
      );
      if (skipped) return;
      expect(reader.getSnapshot().data[0]?.stagingOutcome).toEqual(
        pending!.stagingOutcome,
      );
      reader.loadOlder();
      await vi.waitFor(() =>
        expect(reader.getSnapshot().data.map(row => row.id)).toEqual([
          'cmd_session',
          'cmd_direct',
        ]),
      );
      rows.unshift({
        ...direct,
        id: 'cmd_new',
        actorCommandIndex: 4,
        aggregateIndex: 9,
      });
      window.dispatchEvent(new Event('online'));
      await vi.waitFor(() =>
        expect(reader.getSnapshot().data.map(row => row.id)).toEqual([
          'cmd_new',
          'cmd_session',
          'cmd_direct',
        ]),
      );
      const reading = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const read = connection.readHistoryPage;
      connection.readHistoryPage = async (request, cached) => {
        reading.resolve();
        await resume.promise;
        return read(request, cached);
      };
      rows.unshift(
        ...[7, 6, 5].map(actorCommandIndex => ({
          ...direct,
          id: 'cmd_' + actorCommandIndex,
          actorCommandIndex,
          aggregateIndex: actorCommandIndex + 7,
        })),
      );
      window.dispatchEvent(new Event('online'));
      await reading.promise;
      reader.loadOlder();
      resume.resolve();
      await vi.waitFor(() =>
        expect(
          reader.getSnapshot().data.map(row => row.actorCommandIndex),
        ).toEqual([7, 6, 5, 4, 3, 2, 1]),
      );
      expect(reader.getSnapshot().hasOlder).toBe(false);
      const late = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      connection.readHistoryPage = async (request, cached) => {
        started.resolve();
        await late.promise;
        return read(request, cached);
      };
      window.dispatchEvent(new Event('online'));
      await started.promise;
      await session.dispose();
      late.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(reader.getSnapshot().data).toEqual([]);
    } finally {
      stop();
      await session.dispose();
      vi.unstubAllGlobals();
    }
  },
);
