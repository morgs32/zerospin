/// <reference types="vite/client" />
// @vitest-environment jsdom

import { act } from 'react';

import { webcrypto } from 'node:crypto';

import { makeMockAggregateSession } from '@zerospin/browser';
import type * as ZerospinReact from '@zerospin/react';
import {
  stageServiceSessionCommand,
  type ISubmission,
  type ISubmissionRequest,
} from '@zerospin/react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
/* oxlint-disable eslint/no-restricted-imports -- Exercise the real inbox and its invitee Session. */
import { InvitationInbox } from '../src/InvitationInbox.tsx';
import { inviteeSession } from '../src/zerospin/inviteeSession.ts';
/* oxlint-enable eslint/no-restricted-imports */

const { useLiveQuery, useConnectedAggregateSession, staged } = vi.hoisted(
  () => ({
    useLiveQuery: vi.fn(),
    useConnectedAggregateSession: vi.fn(),
    staged: [] as {
      session: Parameters<
        typeof ZerospinReact.stageAggregateSessionCommand
      >[0]['session'];
      result: ReturnType<typeof ZerospinReact.stageAggregateSessionCommand>;
    }[],
  }),
);

vi.mock('@zerospin/react', async importOriginal => {
  const react = await importOriginal<typeof ZerospinReact>();
  return {
    ...react,
    useSession: vi.fn(),
    useLiveQuery,
    useConnectedAggregateSession,
    stageAggregateSessionCommand: (
      props: Parameters<typeof react.stageAggregateSessionCommand>[0],
    ) => {
      const result = react.stageAggregateSessionCommand(props);
      staged.push({ session: props.session, result });
      return result;
    },
    stageServiceSessionCommand: vi.fn(),
  };
});

vi.mock('../src/zerospin/invitee.worker?sharedworker&url', () => ({
  default: 'invitee.worker.js',
}));

// 1. Offline, stage Red's acceptance while Blue's Session is unavailable.
// 2. Prepare Blue's Session and stage its decline for the same invitation ID.
// 3. Hide both offers, then settle each response through its Team's submissions.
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
  const submissions = new Map<typeof red, ISubmission[]>();
  const reader = (session: typeof red) =>
    vi.fn(async ({ limit, beforePushIndex = Infinity }: ISubmissionRequest) =>
      (submissions.get(session) ?? [])
        .filter(row => row.pushIndex < beforePushIndex)
        .slice(0, limit),
    );
  const readBlue = reader(blue);
  Object.assign(red, { readSubmissions: reader(red) });
  Object.assign(blue, { readSubmissions: readBlue });
  const original = {
    id: null,
    contractVersion: 1,
    actorName: 'invitee',
    actorVersion: 1,
    stagingOutcome: null,
    pushIndex: 1,
  } as const;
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

  // 1. Only the prepared Red Session can stage a response.
  await render();
  expect(row('blue')?.textContent).toContain('Connect to respond');
  expect(row('blue')?.querySelector('button')).toBeNull();
  await clickResponse('red', 'Accept');
  expect(row('red')?.textContent).toContain('Acceptance queued');
  expect(row('blue')?.textContent).toContain('Connect to respond');

  // 2. Both prepared Sessions can stage independently.
  await blue.initialize();
  prepared.set('blue', blue);
  await render();
  await clickResponse('blue', 'Decline');
  expect(row('red')?.textContent).toContain('Acceptance queued');
  expect(row('blue')?.textContent).toContain('Decline queued');
  expect(staged).toHaveLength(2);
  const [redResponse, blueResponse] = staged;
  if (
    redResponse?.result._tag !== 'Success' ||
    blueResponse?.result._tag !== 'Success'
  ) {
    expect.fail('Expected both Team responses to stage');
  }
  expect(redResponse.session).toBe(red);
  expect(blueResponse.session).toBe(blue);
  const accept = redResponse.result.success;
  const decline = blueResponse.result.success;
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
  expect(accept.sessionId).not.toBe(decline.sessionId);
  expect(accept.sessionIndex).toBe(decline.sessionIndex);
  expect(stageServiceSessionCommand).not.toHaveBeenCalled();

  // 3. A hidden response waits for its own Team outcome.
  offers = [];
  await render();
  expect(row('red')?.textContent).toContain('Waiting for the team…');
  expect(row('blue')?.textContent).toContain('Waiting for the team…');
  submissions.set(blue, [
    ...Array.from({ length: 50 }, (_, index) => ({
      ...decline,
      ...original,
      payload: { invitationId: offer.id, userId: 'bob' },
      pushIndex: 51 - index,
      commandName: 'sendMessage',
      outcome: null,
    })),
    {
      ...decline,
      ...original,
      payload: { invitationId: offer.id, userId: 'bob' },
      outcome: {
        _tag: 'Success',
        finalizedAt: new Date(),
        success: null,
      },
    },
  ]);
  await render();
  expect(readBlue).toHaveBeenCalledWith({ limit: 50, beforePushIndex: 2 });
  expect(row('blue')).toBeUndefined();
  expect(row('red')?.textContent).toContain('Waiting for the team…');

  submissions.set(red, [
    {
      ...accept,
      ...original,
      payload: { invitationId: offer.id, userId: 'bob' },
      outcome: {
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
