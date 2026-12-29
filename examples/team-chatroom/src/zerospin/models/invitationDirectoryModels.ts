import * as sdk from '@zerospin/sdk';

import { teamInvitation, teamInvitationV1 } from './teamInvitationV1.ts';

const exposedInvitationV1 = sdk.makeLimitedModel({
  definition: teamInvitation,
  version: 1,
  attributes: {
    targetEmail: teamInvitationV1.attributes.targetEmail,
    targetUserId: teamInvitationV1.attributes.targetUserId,
    role: teamInvitationV1.attributes.role,
    expiresAt: teamInvitationV1.attributes.expiresAt,
    status: teamInvitationV1.attributes.status,
    respondedByUserId: teamInvitationV1.attributes.respondedByUserId,
  },
  indexes: [],
});

export const invitationDirectoryModels = {
  teamInvitation: exposedInvitationV1,
};
