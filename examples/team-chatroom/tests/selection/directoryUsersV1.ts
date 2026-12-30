import { makeService } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Subscribe to Team Chatroom's registered directory. */
import { team } from '../../src/zerospin/team.ts';
import { users } from '../../src/zerospin/users.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directoryPublisherV1 } from './directoryPublisherV1.ts';
import { directoryReaderV1 } from './directoryReaderV1.ts';
import { invitationObservationV1 } from './invitationObservationV1.ts';

export const directoryUsers = makeService({
  definition: users,
  version: 1,
  models: { invitationObservation: invitationObservationV1 },
  subscriptions: {
    directoryPublisher: {
      aggregate: team,
      version: 2,
      actor: directoryPublisherV1,
    },
  },
  actors: { directoryReader: directoryReaderV1 },
});
