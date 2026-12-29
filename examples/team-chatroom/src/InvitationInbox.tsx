import { useEffect, useEffectEvent } from 'react';

import { Button } from '@base-ui/react/button';
import {
  makeServiceSessionModelId,
  stageServiceSessionCommand,
  useLiveQuery,
  useSession,
} from '@zerospin/react';

import { InvitationRow } from './InvitationRow.tsx';
import { emailCheckV1 } from './zerospin/models/emailCheckV1.ts';
import { invitationActionV1 } from './zerospin/models/invitationActionV1.ts';
import { teamInvitations } from './zerospin/models/teamInvitations.ts';
import { usersSession } from './zerospin/usersSession.ts';

const responseLabel = {
  verifying: 'Checking your email…',
  pending: 'Waiting for the team…',
  accepted: 'Accepted',
  declined: 'Declined',
  refused: 'Response refused',
  failed: 'Response failed. Try again if the invitation is still available.',
};

export function InvitationInbox(props: {
  canRefresh: boolean;
  onOpenTeam: (teamId: string) => void;
  clearError: () => void;
}) {
  const { canRefresh, onOpenTeam, clearError } = props;
  const session = useSession(usersSession);
  const { data: check } = useLiveQuery({
    session,
    query: db => db.findFirst(emailCheckV1),
  });
  const { data: invitations } = useLiveQuery({
    session,
    query: db =>
      db.findMany(teamInvitations.teamInvitation, {
        orderBy: { createdAt: 'desc' },
      }),
  });
  const { data: actions } = useLiveQuery({
    session,
    query: db =>
      db.findMany(invitationActionV1, { orderBy: { createdAt: 'desc' } }),
  });

  // A refresh would supersede the email proof for a response in progress.
  const checking =
    check?.status === 'pending' ||
    actions.some(action => action.status === 'verifying');
  function refresh() {
    if (!canRefresh || checking) return;
    clearError();
    stageServiceSessionCommand({
      session,
      contractName: 'refreshInvitations',
      payload: {},
    });
  }
  const checkOnFocus = useEffectEvent(() => {
    if (navigator.onLine) refresh();
  });
  useEffect(() => {
    checkOnFocus();
    window.addEventListener('focus', checkOnFocus);
    return () => window.removeEventListener('focus', checkOnFocus);
  }, [session]);

  // Responses belong to this user even when the matching email or offer disappears.
  const responses = actions.map(action => ({
    action,
    invitation: invitations.find(
      offer =>
        offer.aggregateId === action.teamId &&
        offer.resourceId === action.invitationId,
    ),
  }));
  const offers = invitations.filter(
    offer =>
      !responses.some(
        ({ action, invitation }) =>
          invitation?.id === offer.id &&
          action.status !== 'refused' &&
          action.status !== 'failed',
      ),
  );
  return (
    <>
      {check?.status === 'failed' && (
        <p role="alert">Could not check your verified email addresses.</p>
      )}
      {canRefresh ? (
        <Button className="secondary" disabled={checking} onClick={refresh}>
          {checking
            ? 'Checking email…'
            : check?.status === 'failed'
              ? 'Retry email check'
              : 'Refresh invitations'}
        </Button>
      ) : (
        <p>
          Offline. Reconnect to check your email addresses and send queued
          responses.
        </p>
      )}
      {!checking && offers.length === 0 && <p>No new invitations.</p>}
      <ul>
        {offers.map(invitation => (
          <InvitationRow
            key={invitation.id}
            invitation={invitation}
            title={'Team ' + invitation.aggregateId}
          >
            <div className="responses">
              {(['accept', 'decline'] as const).map(action => (
                <Button
                  key={action}
                  className={action === 'decline' ? 'secondary' : ''}
                  disabled={checking && invitation.targetEmail !== null}
                  onClick={() => {
                    clearError();
                    stageServiceSessionCommand({
                      session,
                      contractName: 'respondToInvitation',
                      payload: {
                        teamId: invitation.aggregateId,
                        invitationId: invitation.resourceId,
                        actionId: makeServiceSessionModelId({
                          session,
                          model: invitationActionV1,
                        }),
                        action,
                      },
                    });
                  }}
                >
                  {action === 'accept' ? 'Accept' : 'Decline'}
                </Button>
              ))}
            </div>
          </InvitationRow>
        ))}
      </ul>
      {actions.length > 0 && <h2>Your responses</h2>}
      <ul aria-live="polite">
        {responses.map(({ action, invitation }) => (
          <li className="invitation" key={action.id}>
            <div>
              <strong>Team {action.teamId}</strong>
              {invitation && ' · ' + invitation.role}
              <small>{responseLabel[action.status]}</small>
            </div>
            {action.status === 'accepted' && (
              <Button onClick={() => onOpenTeam(action.teamId)}>
                Open team
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
