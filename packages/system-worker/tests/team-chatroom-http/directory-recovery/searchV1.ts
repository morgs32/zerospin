import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Reuse the Team and Actor declarations from Team Chatroom. */
import { invitationDirectoryV1 } from '../../../../../examples/team-chatroom/src/zerospin/actors/invitationDirectoryV1.ts';
import { team } from '../../../../../examples/team-chatroom/src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

export const searchV1 = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
  subscriptions: {
    teamInvitations: {
      aggregate: team,
      version: 2,
      actor: invitationDirectoryV1,
    },
  },
});
