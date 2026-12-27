import * as sdk from '@zerospin/sdk';

export const teamInvitation = sdk.defineModel({
  name: 'teamInvitation',
  abbreviation: 'inv',
});

export const teamInvitationV1 = sdk.makeModel({
  definition: teamInvitation,
  version: 1,
  attributes: {
    requestedByUserId: sdk.primitives.text(),
    targetEmail: sdk.primitives.text({ nullable: true }),
    targetUserId: sdk.primitives.text({ nullable: true }),
    role: sdk.primitives.enum({ values: ['member', 'admin'] }),
    expiresAt: sdk.primitives.integer(),
    status: sdk.primitives.enum({
      values: ['pending', 'accepted', 'declined', 'revoked'],
    }),
    respondedByUserId: sdk.primitives.text({ nullable: true }),
    responseActionId: sdk.primitives.text({ nullable: true }),
  },
  indexes: [],
});
