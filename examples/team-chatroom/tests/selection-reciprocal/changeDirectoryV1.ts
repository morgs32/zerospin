import {
  defineAggregateContract,
  makeCommandOperation,
  makeContract,
  prefixId,
  primitives,
} from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { usersService } from '../selection/mutualDefinitions.ts';
import { saveProfile } from '../selection/saveProfileV1.ts';

import { invitation } from './invitationModelV1.ts';
import { membership } from './membershipModelV1.ts';
import { organization } from './organizationModelV1.ts';

export const changeDirectoryV1 = makeContract({
  definition: defineAggregateContract('changeDirectory'),
  version: 1,
  payload: {
    action: primitives.enum({
      values: ['create', 'add', 'remove', 'invite', 'accept'],
    }),
    userId: primitives.text(),
  },
  models: { invitation: { model: invitation, fields: ['userId'] } },
  operations: {
    createOrganization: organization.operations.create,
    addMember: membership.operations.create,
    removeMember: membership.operations.delete,
    createInvitation: invitation.operations.create,
    closeInvitation: invitation.operations.delete,
    saveProfile: makeCommandOperation({
      destination: { service: usersService, version: 1 },
      contract: saveProfile,
    }),
  },
  program: Effect.fn('changeDirectory')(function* ({
    aggregateId: organizationId,
    db,
    operations,
    payload,
  }) {
    const { action, userId } = payload;
    const resourceId = prefixId(membership, userId);
    const invitationId = prefixId(invitation, userId);
    if (action === 'invite') {
      yield* operations.createInvitation({
        resourceId: invitationId,
        attributes: { userId },
      });
      return;
    }
    if (action === 'accept') {
      const offered = yield* db.findFirst(invitation, {
        where: { id: { eq: invitationId } },
      });
      if (!offered || offered.userId !== userId) {
        return yield* Effect.die(new Error('Missing invitation to accept'));
      }
      yield* operations.closeInvitation({ resourceId: invitationId });
      yield* operations.saveProfile({
        payload: { userId, organizationId, username: 'Invited member' },
      });
    }
    if (action === 'remove') {
      yield* operations.removeMember({ resourceId });
      return;
    }
    if (action === 'create') {
      yield* operations.createOrganization({
        resourceId: prefixId(organization, 'directory'),
        attributes: { name: organizationId },
      });
    }
    yield* operations.addMember({
      resourceId,
      attributes: {
        organizationId,
        userId,
        internalNote: 'private fixture note',
      },
    });
  }),
});
