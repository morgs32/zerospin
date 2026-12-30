import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Subscribe to Team Chatroom's registered directory. */
import { team } from '../../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryPublisherV1 } from './directoryPublisherV1.ts';

export const directorySearchV1 = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
  subscriptions: {
    directoryPublisher: {
      aggregate: team,
      version: 2,
      actor: directoryPublisherV1,
    },
  },
});
