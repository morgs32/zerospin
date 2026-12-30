import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- The Organization owns Team Chatroom’s member and message rows. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { organizationMemberV1 } from './organizationMemberV1.ts';
import { users } from './profileServiceV1.ts';

export const organization = server.makeAggregate({
  definition: sdk.defineAggregate({ name: 'organization' }),
  version: 1,
  models: { membership: membershipV1, message: messageV1 },
  actors: { member: organizationMemberV1 },
  subscriptions: {
    memberProfilePublisher: {
      service: users,
      version: 1,
      actor: memberProfilePublisherV1,
    },
  },
});
