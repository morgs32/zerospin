import * as sdk from '@zerospin/sdk';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { invitationAction } from '../models/invitationActionV1.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';
import {
  teamInvitation,
  teamInvitationV1,
} from '../models/teamInvitationV1.ts';

import { publishInvitation } from './publishInvitation.ts';

export const applyInvitationActionV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('applyInvitationAction'),
  version: 1,
  payload: {
    actionId: sdk.modelId({ model: invitationAction }),
    invitationId: sdk.modelId({ model: teamInvitation }),
    userId: sdk.primitives.text(),
    action: sdk.primitives.enum({ values: ['accept', 'decline'] }),
    verifiedEmail: sdk.primitives.text({ nullable: true }),
    observedAt: sdk.primitives.integer(),
  },
  result: Schema.Literals(['accepted', 'declined', 'refused']),
  models: {
    membership: { model: membershipV1, fields: [] },
    teamAdmin: { model: teamAdminV1, fields: [] },
    teamInvitation: {
      model: teamInvitationV1,
      fields: [
        'targetEmail',
        'targetUserId',
        'role',
        'expiresAt',
        'status',
        'respondedByUserId',
        'responseActionId',
        'createdAt',
      ],
    },
  },
  operations: {
    addMember: membershipV1.operations.create,
    grantAdmin: teamAdminV1.operations.create,
    respond: teamInvitationV1.operations.update,
    publishInvitation,
  },
  program: Effect.fn('applyInvitationAction')(function* (input) {
    const { aggregateId, db, payload, operations } = input;
    const {
      invitationId,
      actionId,
      userId,
      action,
      verifiedEmail,
      observedAt,
    } = payload;
    const invitation = yield* db.findFirst(teamInvitationV1, {
      where: { id: { eq: invitationId } },
    });
    if (!invitation || !userId || !actionId) return 'refused' as const;
    const { targetUserId, targetEmail, role, expiresAt } = invitation;
    const matches =
      targetUserId !== null
        ? targetUserId === userId
        : targetEmail !== null &&
          targetEmail === verifiedEmail?.trim().toLowerCase();
    if (!matches) return 'refused' as const;

    // A retry may report an earlier decision, but must never restore removed access.
    const status =
      action === 'accept' ? ('accepted' as const) : ('declined' as const);
    if (invitation.status !== 'pending') {
      return invitation.status === status &&
        invitation.responseActionId === actionId &&
        invitation.respondedByUserId === userId
        ? status
        : ('refused' as const);
    }
    const now = yield* Clock.currentTimeMillis;
    if (
      observedAt < invitation.createdAt.getTime() ||
      observedAt > now ||
      now >= expiresAt
    ) {
      return 'refused' as const;
    }

    if (status === 'accepted') {
      const memberId = sdk.prefixId(membershipV1, userId);
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: memberId } },
      });
      if (!member) {
        yield* operations.addMember({
          resourceId: memberId,
          attributes: { userId },
        });
      }
      if (role === 'admin') {
        const adminId = sdk.prefixId(teamAdminV1, userId);
        const admin = yield* db.findFirst(teamAdminV1, {
          where: { id: { eq: adminId } },
        });
        if (!admin) {
          yield* operations.grantAdmin({
            resourceId: adminId,
            attributes: { userId },
          });
        }
      }
    }
    yield* operations.respond({
      resourceId: invitationId,
      attributes: {
        status,
        respondedByUserId: userId,
        responseActionId: actionId,
      },
    });
    yield* operations.publishInvitation({
      payload: {
        teamId: aggregateId,
        invitationId,
        targetEmail,
        targetUserId,
        role,
        expiresAt,
        status,
        respondedByUserId: userId,
      },
    });
    return status;
  }),
});
