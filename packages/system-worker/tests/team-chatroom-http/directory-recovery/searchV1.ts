import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Reuse the Team and Actor declarations from Team Chatroom. */
import { invitationPublisherV1 } from '../../../../../examples/team-chatroom/src/zerospin/actors/invitationPublisherV1.ts';
import { team } from '../../../../../examples/team-chatroom/src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

export const searchV1 = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
  subscriptions: {
    invitationPublisher: {
      aggregate: team,
      version: 2,
      actor: invitationPublisherV1,
    },
  },
});
