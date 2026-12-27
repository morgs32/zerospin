import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { addressId, addressV1 } from '../models/addressV1.ts';
import { directoryInvitationV1 } from '../models/directoryInvitationV1.ts';
import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

export const receiveInvitationV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('receiveInvitation'),
  version: 1,
  payload: {
    teamId: directoryInvitationV1.attributes.teamId,
    invitationId: directoryInvitationV1.attributes.invitationId,
    targetEmail: teamInvitationV1.attributes.targetEmail,
    targetUserId: teamInvitationV1.attributes.targetUserId,
    role: teamInvitationV1.attributes.role,
    expiresAt: teamInvitationV1.attributes.expiresAt,
    status: teamInvitationV1.attributes.status,
    respondedByUserId: teamInvitationV1.attributes.respondedByUserId,
  },
  models: {
    address: { model: addressV1, fields: [] },
    directoryInvitation: { model: directoryInvitationV1, fields: ['status'] },
  },
  operations: {
    createAddress: addressV1.operations.create,
    publish: directoryInvitationV1.operations.create,
    decide: directoryInvitationV1.operations.update,
  },
  program: Effect.fn('receiveInvitation')(function* ({
    db,
    operations,
    payload,
  }) {
    const { targetEmail, ...offer } = payload;
    const { teamId, invitationId, status, respondedByUserId } = offer;
    // Invitation IDs are local to a Team. A delayed initial delivery cannot reopen a decision.
    const resourceId = sdk.prefixId(
      directoryInvitationV1,
      `${teamId.length}_${teamId}_${invitationId}`,
    );
    const previous = yield* db.findFirst(directoryInvitationV1, {
      where: { id: { eq: resourceId } },
    });
    if (previous) {
      if (previous.status === 'pending' && status !== 'pending') {
        yield* operations.decide({
          resourceId,
          attributes: { status, respondedByUserId },
        });
      }
      return;
    }
    const id = targetEmail === null ? null : addressId(targetEmail);
    if (id !== null && targetEmail !== null) {
      const existing = yield* db.findFirst(addressV1, {
        where: { id: { eq: id } },
      });
      if (!existing) {
        yield* operations.createAddress({
          resourceId: id,
          attributes: { email: targetEmail, userId: null, observedAt: null },
        });
      }
    }
    yield* operations.publish({
      resourceId,
      attributes: { ...offer, addressId: id },
    });
  }),
});
