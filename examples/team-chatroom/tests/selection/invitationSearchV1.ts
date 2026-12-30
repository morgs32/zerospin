import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Search subscribes to the same Team invitations as Users.
import { invitationPublisherV1 } from '../../src/zerospin/actors/invitationPublisherV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Use the registered Aggregate definition.
import { team } from '../../src/zerospin/team.ts';

export const invitationSearchV1 = makeService({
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
