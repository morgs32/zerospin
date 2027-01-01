/// <reference types="vite/client" />
// @vitest-environment jsdom

import { act } from 'react';

import { webcrypto } from 'node:crypto';

import { makeMockAggregateSession } from '@zerospin/browser';
import type * as ZerospinReact from '@zerospin/react';
import {
  stageAggregateSessionCommand,
  stageServiceSessionCommand,
  type ICommandHistoryEntry,
} from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
/* oxlint-disable eslint/no-restricted-imports -- Exercise the real inbox and its invitee Session. */
import { InvitationInbox } from '../src/InvitationInbox.tsx';
import { inviteeSession } from '../src/zerospin/inviteeSession.ts';
/* oxlint-enable eslint/no-restricted-imports */

const { useLiveQuery, useConnectedAggregateSession, useCommandHistory } =
  vi.hoisted(() => ({
    useLiveQuery: vi.fn(),
    useConnectedAggregateSession: vi.fn(),
    useCommandHistory: vi.fn(),
  }));

vi.mock('@zerospin/react', async importOriginal => {
  const react = await importOriginal<typeof ZerospinReact>();
  return {
    ...react,
    useSession: vi.fn(),
    useLiveQuery,
    useConnectedAggregateSession,
    useCommandHistory,
    stageAggregateSessionCommand: vi.fn(react.stageAggregateSessionCommand),
    stageServiceSessionCommand: vi.fn(),
  };
});

vi.mock('../src/zerospin/invitee.worker?sharedworker&url', () => ({
  default: 'invitee.worker.js',
}));

it('queues and settles responses to equal invitation IDs independently by Team', async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const connection = vi
    .spyOn(navigator, 'onLine', 'get')
    .mockReturnValue(false);
  allowOnlyLocalSqliteWasm();
  const red = makeMockAggregateSession({
    definition: inviteeSession,
    aggregateId: 'red',
    identity: { userId: 'bob' },
  });
  const blue = makeMockAggregateSession({
    definition: inviteeSession,
    aggregateId: 'blue',
    identity: { userId: 'bob' },
  });
  const inbox = document.createElement('div');
  const root = createRoot(inbox);
  onTestFinished(async () => {
    await act(() => root.unmount());
    await Promise.all([red.dispose(), blue.dispose()]);
    connection.mockRestore();
    vi.unstubAllGlobals();
  });

  const offer = {
    id: 'inv_shared',
    status: 'pending',
    expiresAt: Date.now() + 60_000,
  } as const;
  let offers = [
    { aggregateId: 'red', resource: { ...offer, role: 'member' } },
    { aggregateId: 'blue', resource: { ...offer, role: 'admin' } },
  ];
  const prepared = new Map<string, typeof red>([['red', red]]);
  const history = new Map<
    typeof red,
    Pick<ICommandHistoryEntry, 'sessionId' | 'sessionIndex' | 'outcome'>[]
  >();
  useLiveQuery.mockImplementation(({ query }) => ({
    data: query({
      findFirst: () => undefined,
      findMany: () => offers,
    }),
  }));
  useConnectedAggregateSession.mockImplementation(
    (definition, { aggregateId }) => ({
      session: definition === inviteeSession ? prepared.get(aggregateId) : null,
    }),
  );
  useCommandHistory.mockImplementation(({ session }) => ({
    data: history.get(session) ?? [],
  }));
  await red.initialize();

  const props = { onOpenTeam: vi.fn(), clearError: vi.fn() };
  const render = () => act(() => root.render(<InvitationInbox {...props} />));
  const row = (teamId: string) =>
    Array.from(inbox.querySelectorAll('li')).find(
      item => item.querySelector('strong')?.textContent === 'Team ' + teamId,
    );
  const clickResponse = (teamId: string, label: string) => {
    const button = Array.from(row(teamId)!.querySelectorAll('button')).find(
      candidate => candidate.textContent === label,
    );
    if (!button) expect.fail('Missing ' + label + ' for Team ' + teamId);
    return act(() => button.click());
  };

  await render();
  expect(row('blue')?.textContent).toContain('Connect to respond');
  expect(row('blue')?.querySelector('button')).toBeNull();
  await clickResponse('red', 'Accept');
  expect(row('red')?.textContent).toContain('Acceptance queued');
  expect(row('blue')?.textContent).toContain('Connect to respond');

  await blue.initialize();
  prepared.set('blue', blue);
  await render();
  await clickResponse('blue', 'Decline');
  expect(row('red')?.textContent).toContain('Acceptance queued');
  expect(row('blue')?.textContent).toContain('Decline queued');
  const staged = vi.mocked(stageAggregateSessionCommand);
  expect(staged).toHaveBeenCalledTimes(2);
  expect(staged.mock.calls[0]![0].session).toBe(red);
  expect(staged.mock.calls[1]![0].session).toBe(blue);
  const [accept, decline] = staged.mock.results.map(result => {
    const submission = result.value;
    if (submission._tag !== 'Success') {
      expect.fail('Expected a staged response');
    }
    return submission.success;
  });
  expect([accept, decline]).toMatchObject([
    {
      aggregateId: 'red',
      commandName: 'acceptInvitation',
      payload: { invitationId: 'inv_shared', userId: 'bob' },
    },
    {
      aggregateId: 'blue',
      commandName: 'declineInvitation',
      payload: { invitationId: 'inv_shared', userId: 'bob' },
    },
  ]);
  expect(accept!.sessionId).not.toBe(decline!.sessionId);
  expect(accept!.sessionIndex).toBe(decline!.sessionIndex);
  expect(stageServiceSessionCommand).not.toHaveBeenCalled();

  offers = [];
  await render();
  expect(row('red')?.textContent).toContain('Waiting for the team…');
  expect(row('blue')?.textContent).toContain('Waiting for the team…');
  history.set(blue, [
    {
      ...decline!,
      outcome: {
        phase: 'execution',
        _tag: 'Success',
        finalizedAt: new Date(),
        success: null,
      },
    },
  ]);
  await render();
  expect(row('blue')).toBeUndefined();
  expect(row('red')?.textContent).toContain('Waiting for the team…');

  history.set(red, [
    {
      ...accept!,
      outcome: {
        phase: 'execution',
        _tag: 'Failure',
        finalizedAt: new Date(),
        failure: {
          _tag: 'ZerospinError',
          code: 'invitation-unavailable',
          message: 'Invitation unavailable',
          status: null,
          extra: null,
        },
      },
    },
  ]);
  await render();
  expect(row('red')?.querySelector('[role="alert"]')?.textContent).toContain(
    'Invitation unavailable',
  );
});
