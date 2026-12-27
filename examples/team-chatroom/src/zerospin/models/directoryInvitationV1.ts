import * as sdk from '@zerospin/sdk';

import { address } from './addressV1.ts';
import { teamInvitation, teamInvitationV1 } from './teamInvitationV1.ts';

export const directoryInvitation = sdk.defineModel({
  name: 'directoryInvitation',
  abbreviation: 'din',
});

export const directoryInvitationV1 = sdk.makeModel({
  definition: directoryInvitation,
  version: 1,
  attributes: {
    teamId: sdk.primitives.text(),
    invitationId: sdk.modelId({ model: teamInvitation }),
    addressId: sdk.modelRef({
      model: address,
      relation: 'address',
      inverse: 'invitations',
      nullable: true,
    }),
    targetUserId: teamInvitationV1.attributes.targetUserId,
    role: teamInvitationV1.attributes.role,
    expiresAt: teamInvitationV1.attributes.expiresAt,
    status: teamInvitationV1.attributes.status,
    respondedByUserId: teamInvitationV1.attributes.respondedByUserId,
  },
  indexes: [
    { name: 'invitation_by_address', columns: ['addressId'] },
    { name: 'invitation_by_user', columns: ['targetUserId'] },
    { name: 'invitation_by_responder', columns: ['respondedByUserId'] },
  ],
});
