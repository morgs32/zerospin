import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Search subscribes to the same Team invitations as Users.
import { teamInvitations } from '../../src/zerospin/models/teamInvitations.ts';

export const invitationSearchV1 = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
  imports: { teamInvitation: teamInvitations },
});
