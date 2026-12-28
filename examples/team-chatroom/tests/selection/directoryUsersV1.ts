import { makeQueryDbVersion } from '@zerospin/sdk';
import {
  defineServiceActor,
  makeActor,
  makeService,
} from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Use the registered Users name.
import { users } from '../../src/zerospin/users.ts';

import { membership, teamInvitation } from './directoryImports.ts';
import { readInvitation } from './readInvitationV1.ts';

const db = makeQueryDbVersion({ models: { teamInvitation } });
export const directoryUsers = makeService({
  definition: users,
  version: 1,
  models: {},
  imports: { teamInvitation, membership },
  actors: {
    system: makeActor({
      definition: defineServiceActor({ name: 'system' }),
      version: 1,
      db,
      selections: { teamInvitation: db.findMany(teamInvitation) },
      contracts: { readInvitation },
    }),
  },
});
