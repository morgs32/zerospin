import * as sdk from '@zerospin/sdk';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { memberIdentity } from '../memberIdentity.ts';
import { addressV1 } from '../models/addressV1.ts';
import {
  directoryInvitation,
  directoryInvitationV1,
} from '../models/directoryInvitationV1.ts';
import {
  invitationAction,
  invitationActionV1,
} from '../models/invitationActionV1.ts';

import { applyAction } from './applyAction.ts';
import {
  emailCheckModels,
  emailCheckOperations,
  requestEmailCheck,
} from './refreshInvitationsV1.ts';

export const respondToInvitationV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('respondToInvitation'),
  version: 1,
  payload: {
    userId: memberIdentity.userId,
    directoryId: sdk.modelId({ model: directoryInvitation }),
    actionId: sdk.modelId({ model: invitationAction }),
    action: invitationActionV1.attributes.action,
  },
  failures: {
    unavailable: sdk.ContractError.schema({ code: 'invitation-unavailable' }),
    conflict: sdk.ContractError.schema({
      code: 'invitation-response-conflict',
    }),
  },
  models: {
    ...emailCheckModels,
    address: { model: addressV1, fields: ['userId', 'email'] },
    directoryInvitation: {
      model: directoryInvitationV1,
      fields: [
        'teamId',
        'invitationId',
        'addressId',
        'targetUserId',
        'status',
        'expiresAt',
      ],
    },
    invitationAction: {
      model: invitationActionV1,
      fields: ['userId', 'teamId', 'invitationId', 'action'],
    },
  },
  operations: {
    ...emailCheckOperations,
    record: invitationActionV1.operations.create,
    applyAction,
  },
  program: Effect.fn('respondToInvitation')(function* ({
    db,
    operations,
    failures,
    payload,
  }) {
    const { directoryId, userId, action, actionId } = payload;
    const offer = yield* db.findFirst(directoryInvitationV1, {
      where: { id: { eq: directoryId } },
    });
    const existing = yield* db.findFirst(invitationActionV1, {
      where: { id: { eq: actionId } },
    });
    if (existing) {
      if (
        existing.userId === userId &&
        existing.action === action &&
        existing.teamId === offer?.teamId &&
        existing.invitationId === offer.invitationId
      ) {
        return;
      }
      return yield* failures.conflict.make({
        message: 'This response ID has already been used.',
      });
    }
    const now = yield* Clock.currentTimeMillis;
    const address = offer?.addressId
      ? yield* db.findFirst(addressV1, {
          where: { id: { eq: offer.addressId }, userId: { eq: userId } },
        })
      : null;
    if (
      !offer ||
      offer.status !== 'pending' ||
      now >= offer.expiresAt ||
      (offer.targetUserId !== null ? offer.targetUserId !== userId : !address)
    ) {
      return yield* failures.unavailable.make({
        message: 'This invitation is no longer available to you.',
      });
    }
    const { teamId, invitationId } = offer;
    // Record the recipient from the selected offer before asking Clerk. A later
    // address change must not redirect this response to a different invitation.
    yield* operations.record({
      resourceId: actionId,
      attributes: {
        userId,
        teamId,
        invitationId,
        action,
        targetEmail: address?.email ?? null,
        status: address ? 'verifying' : 'pending',
      },
    });
    if (address) {
      return yield* requestEmailCheck({ db, operations, userId, actionId });
    }
    yield* operations.applyAction({
      aggregateId: teamId,
      payload: {
        userId,
        invitationId,
        actionId,
        action,
        verifiedEmail: null,
        observedAt: now,
      },
    });
  }),
});
