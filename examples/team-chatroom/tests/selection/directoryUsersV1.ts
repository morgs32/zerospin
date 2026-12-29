import { makeService } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Subscribe to Team Chatroom's registered directory. */
import { team } from '../../src/zerospin/team.ts';
import { users } from '../../src/zerospin/users.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { directorySystem } from './directorySystemV1.ts';
import { directory } from './directoryV1.ts';

export const directoryUsers = makeService({
  definition: users,
  version: 1,
  models: {},
  subscriptions: {
    directory: { aggregate: team, version: 2, actor: directory },
  },
  actors: { system: directorySystem },
});
