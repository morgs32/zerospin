import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { memberIdentity } from '../memberIdentity.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';
import {
  teamInvitation,
  teamInvitationV1,
} from '../models/teamInvitationV1.ts';

import { publishInvitation } from './publishInvitation.ts';
import { adminRequired, requireTeamAdmin } from './requireTeamAdmin.ts';

export const revokeInvitationV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('revokeInvitation'),
  version: 1,
  payload: {
    invitationId: sdk.modelId({ model: teamInvitation }),
    requestedByUserId: memberIdentity.userId,
  },
  models: {
    membership: { model: membershipV1, fields: [] },
    teamAdmin: { model: teamAdminV1, fields: [] },
    teamInvitation: {
      model: teamInvitationV1,
      fields: ['targetEmail', 'targetUserId', 'role', 'expiresAt', 'status'],
    },
  },
  failures: {
    adminRequired,
    unavailable: sdk.ContractError.schema({ code: 'invitation-unavailable' }),
  },
  guard: requireTeamAdmin,
  operations: {
    revoke: teamInvitationV1.operations.update,
    publishInvitation,
  },
  program: Effect.fn('revokeInvitation')(function* (input) {
    const { aggregateId, db, payload, failures, operations } = input;
    const { invitationId } = payload;
    const invitation = yield* db.findFirst(teamInvitationV1, {
      where: { id: { eq: invitationId } },
    });
    if (invitation?.status === 'revoked') return;
    if (!invitation || invitation.status !== 'pending') {
      return yield* failures.unavailable.make({
        message: 'Only a pending invitation can be revoked.',
      });
    }
    yield* operations.revoke({
      resourceId: invitationId,
      attributes: { status: 'revoked' },
    });
    const { targetEmail, targetUserId, role, expiresAt } = invitation;
    yield* operations.publishInvitation({
      payload: {
        teamId: aggregateId,
        invitationId,
        targetEmail,
        targetUserId,
        role,
        expiresAt,
        status: 'revoked',
        respondedByUserId: null,
      },
    });
  }),
});
