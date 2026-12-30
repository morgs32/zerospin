// oxlint-disable-next-line eslint/no-restricted-imports -- Selection tests materialize admitted Team Session commands.
import { teamV2 } from '../../src/zerospin/teamV2.ts';

export const inviteeAccess = {
  _tag: 'Authorized' as const,
  access: { verifiedInvitationIds: [] },
};

export function inviteeSession(aggregateId: string, userId: string) {
  return {
    kind: 'actor',
    origin: 'session',
    actorName: 'invitee',
    actorVersion: 1,
    nodeId: `node_${userId}`,
    sessionName: 'invitee',
    sessionId: `sesn_${userId}`,
    sessionIndex: 1,
    pushIndex: 1,
    actorAccess: inviteeAccess,
    claims: {
      aggregateId,
      identity: { userId },
      claims: {},
      projection: {},
      identityBindings: teamV2.actors.invitee.identityBindings,
    },
  } as const;
}
