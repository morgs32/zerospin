import { useState } from 'react';

import { Button } from '@base-ui/react/button';
import { Input } from '@base-ui/react/input';
import {
  makeAggregateSessionModelId,
  stageAggregateSessionCommand,
  useLiveQuery,
  useSession,
} from '@zerospin/react';

import { InvitationRow } from './InvitationRow.tsx';
import { adminSession } from './zerospin/adminSession.ts';
import { teamInvitationV1 } from './zerospin/models/teamInvitationV1.ts';

export function TeamInvitations({ clearError }: { clearError: () => void }) {
  const session = useSession(adminSession);
  const { data: invitations } = useLiveQuery({
    session,
    query: db =>
      db.findMany(teamInvitationV1, { orderBy: { createdAt: 'desc' } }),
  });
  const [byEmail, setByEmail] = useState(true);
  return (
    <div className="team-invitations">
      <h2>Invite a teammate</h2>
      <form
        className="invite-form"
        onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const recipient = String(data.get('recipient')).trim();
          clearError();
          const staged = stageAggregateSessionCommand({
            session,
            contractName: 'inviteMember',
            payload: {
              invitationId: makeAggregateSessionModelId({
                session,
                model: teamInvitationV1,
              }),
              targetEmail: byEmail ? recipient : null,
              targetUserId: byEmail ? null : recipient,
              role: data.get('role') === 'admin' ? 'admin' : 'member',
            },
          });
          if (staged._tag === 'Success') {
            form.reset();
            setByEmail(true);
          }
        }}
      >
        <select
          aria-label="Invite by"
          value={byEmail ? 'email' : 'id'}
          onChange={event => setByEmail(event.target.value === 'email')}
        >
          <option value="email">Email</option>
          <option value="id">User ID</option>
        </select>
        <Input
          key={byEmail ? 'email' : 'id'}
          name="recipient"
          aria-label={byEmail ? 'Email address' : 'User ID'}
          placeholder={byEmail ? 'name@example.com' : 'user_…'}
          type={byEmail ? 'email' : 'text'}
          autoComplete="off"
          required
        />
        <select name="role" aria-label="Team role">
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </select>
        <Button type="submit">Invite</Button>
      </form>
      <small>
        Invitations appear in Team Chatroom and expire in seven days.
      </small>
      <ul>
        {invitations.map(invitation => (
          <InvitationRow
            key={invitation.id}
            invitation={invitation}
            title={invitation.targetEmail ?? invitation.targetUserId ?? ''}
          >
            <Button
              className="secondary"
              onClick={() => {
                clearError();
                stageAggregateSessionCommand({
                  session,
                  contractName: 'revokeInvitation',
                  payload: { invitationId: invitation.id },
                });
              }}
            >
              Revoke
            </Button>
          </InvitationRow>
        ))}
      </ul>
    </div>
  );
}
