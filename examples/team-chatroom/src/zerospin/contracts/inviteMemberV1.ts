import * as sdk from '@zerospin/sdk';
import * as Clock from 'effect/Clock';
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

const sevenDays = 7 * 24 * 60 * 60 * 1000;

export const inviteMemberV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('inviteMember'),
  version: 1,
  payload: {
    invitationId: sdk.modelId({ model: teamInvitation }),
    requestedByUserId: memberIdentity.userId,
    targetEmail: sdk.primitives.text({ nullable: true }),
    targetUserId: sdk.primitives.text({ nullable: true }),
    role: sdk.primitives.enum({ values: ['member', 'admin'] }),
  },
  models: {
    membership: { model: membershipV1, fields: [] },
    teamAdmin: { model: teamAdminV1, fields: [] },
    teamInvitation: {
      model: teamInvitationV1,
      fields: ['requestedByUserId', 'targetEmail', 'targetUserId', 'role'],
    },
  },
  failures: {
    adminRequired,
    invalid: sdk.ContractError.schema({ code: 'invalid-invitation-recipient' }),
    conflict: sdk.ContractError.schema({ code: 'invitation-id-conflict' }),
  },
  guard: requireTeamAdmin,
  operations: {
    createInvitation: teamInvitationV1.operations.create,
    publishInvitation,
  },
  program: Effect.fn('inviteMember')(function* (input) {
    const { aggregateId, db, payload, failures, operations } = input;
    const { invitationId, requestedByUserId, role } = payload;
    const targetEmail = payload.targetEmail?.trim().toLowerCase() ?? null;
    const targetUserId = payload.targetUserId?.trim() ?? null;
    if (
      (targetEmail === null) === (targetUserId === null) ||
      (targetEmail !== null &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) ||
      targetUserId === ''
    ) {
      return yield* failures.invalid.make({
        message: 'Invite one person by email address or user ID.',
      });
    }
    const existing = yield* db.findFirst(teamInvitationV1, {
      where: { id: { eq: invitationId } },
    });
    if (existing) {
      if (
        existing.requestedByUserId !== requestedByUserId ||
        existing.targetEmail !== targetEmail ||
        existing.targetUserId !== targetUserId ||
        existing.role !== role
      ) {
        return yield* failures.conflict.make({
          message: 'This invitation ID already has different terms.',
        });
      }
      return;
    }

    const offer = {
      targetEmail,
      targetUserId,
      role,
      expiresAt: (yield* Clock.currentTimeMillis) + sevenDays,
      status: 'pending' as const,
      respondedByUserId: null,
    };
    yield* operations.createInvitation({
      resourceId: invitationId,
      attributes: { ...offer, requestedByUserId, responseActionId: null },
    });
    yield* operations.publishInvitation({
      payload: { teamId: aggregateId, invitationId, ...offer },
    });
  }),
});
