import { makeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Use the registered Users name.
import { users } from '../../src/zerospin/users.ts';

import { membership, teamInvitation } from './directoryImports.ts';
import { directorySystem } from './directorySystemV1.ts';

export const directoryUsers = makeService({
  definition: users,
  version: 1,
  models: {},
  imports: { teamInvitation, membership },
  actors: { system: directorySystem },
});
