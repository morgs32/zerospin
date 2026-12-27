import * as sdk from '@zerospin/sdk';

import { teamInvitation } from './teamInvitationV1.ts';

export const invitationAction = sdk.defineModel({
  name: 'invitationAction',
  abbreviation: 'iva',
});
export const invitationActionV1 = sdk.makeModel({
  definition: invitationAction,
  version: 1,
  attributes: {
    teamId: sdk.primitives.text(),
    invitationId: sdk.modelId({ model: teamInvitation }),
    userId: sdk.primitives.text(),
    targetEmail: sdk.primitives.text({ nullable: true }),
    action: sdk.primitives.enum({ values: ['accept', 'decline'] }),
    status: sdk.primitives.enum({
      values: [
        'verifying',
        'pending',
        'accepted',
        'declined',
        'refused',
        'failed',
      ],
    }),
  },
  indexes: [{ name: 'action_by_user', columns: ['userId'] }],
});
