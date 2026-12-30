import { upgradeActor } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Restrict the bundled publisher to pending invitations. */
import { invitationPublisherV1 } from '../../src/zerospin/actors/invitationPublisherV1.ts';
import { teamInvitationV1 } from '../../src/zerospin/models/teamInvitationV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

export const invitationPublisherV2 = upgradeActor({
  from: invitationPublisherV1,
  version: 2,
  selections: {
    teamInvitation: invitationPublisherV1.db.findMany(teamInvitationV1, {
      where: { status: { eq: 'pending' } },
    }),
  },
});
