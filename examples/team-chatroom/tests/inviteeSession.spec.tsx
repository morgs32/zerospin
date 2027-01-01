// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';

import { makeMockAggregateSession } from '@zerospin/browser';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
/* oxlint-disable eslint/no-restricted-imports -- Exercise the example’s own controls and invitee Session. */
import {
  InvitationResponses,
  type IStagedResponse,
} from '../src/InvitationResponses.tsx';
import { inviteeSession } from '../src/zerospin/inviteeSession.ts';
/* oxlint-enable eslint/no-restricted-imports */

it('requires a prepared Team Session to respond from the offline inbox', async () => {
  vi.stubGlobal('crypto', webcrypto);
  allowOnlyLocalSqliteWasm();
  const session = makeMockAggregateSession({
    definition: inviteeSession,
    aggregateId: 'red',
    identity: { userId: 'bob' },
  });
  const list = document.createElement('ul');
  const root = createRoot(list);
  onTestFinished(async () => {
    root.unmount();
    await session.dispose();
    vi.unstubAllGlobals();
  });
  const onStaged = vi.fn<(command: IStagedResponse) => void>();
  const onSettled = vi.fn();
  const offers = {
    onStaged,
    onSettled,
    pending: [],
    teamId: 'red',
    online: false,
    invitations: [
      {
        id: 'inv_one',
        role: 'member',
        expiresAt: Date.now() + 60_000,
      } as const,
      { id: 'inv_two', role: 'admin', expiresAt: Date.now() + 60_000 } as const,
    ],
  };
  flushSync(() =>
    root.render(<InvitationResponses {...offers} session={null} />),
  );
  expect(list.textContent).toContain('Connect to respond');
  expect(list.querySelector('button')).toBeNull();

  await session.initialize();
  flushSync(() =>
    root.render(<InvitationResponses {...offers} session={session} />),
  );
  const buttons = list.querySelectorAll('button');
  expect(Array.from(buttons, button => button.textContent)).toEqual([
    'Accept',
    'Decline',
    'Accept',
    'Decline',
  ]);
  buttons[0]!.click();
  buttons[3]!.click();

  const pending = onStaged.mock.calls.map(([command]) => command);
  expect(pending).toMatchObject([
    {
      aggregateId: 'red',
      commandName: 'acceptInvitation',
      payload: { invitationId: 'inv_one', userId: 'bob' },
    },
    {
      aggregateId: 'red',
      commandName: 'declineInvitation',
      payload: { invitationId: 'inv_two', userId: 'bob' },
    },
  ]);
  flushSync(() =>
    root.render(
      <InvitationResponses {...offers} session={session} pending={pending} />,
    ),
  );
  expect(list.textContent).toContain('Acceptance queued');
  expect(list.textContent).toContain('Decline queued');
  expect(list.querySelector('button')).toBeNull();

  // Discovery has dropped both offers. Ignore another Session's result for the same invitation.
  const first = pending[0]!;
  const refused = {
    ...first,
    outcome: {
      _tag: 'Failure',
      phase: 'admission',
      failure: {
        _tag: 'ZerospinError',
        code: 'invitation-unavailable',
        message: 'Invitation unavailable',
        status: null,
        extra: null,
      },
    },
  } as const;
  flushSync(() =>
    root.render(
      <InvitationResponses
        {...offers}
        online
        invitations={[]}
        session={session}
        pending={pending}
        submissions={[
          {
            ...first,
            sessionId: 'sesn_other',
            outcome: {
              _tag: 'Success',
              finalizedAt: new Date(),
              success: null,
            },
          },
          {
            ...first,
            commandName: 'sendMessage',
            outcome: {
              _tag: 'Success',
              success: null,
              finalizedAt: new Date(),
            },
          },
          refused,
        ]}
      />,
    ),
  );
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(
    first,
    'Admission refused. Invitation unavailable',
  );
  expect(onStaged).toHaveBeenCalledTimes(2);
});
