import { upgradeService } from '@zerospin/sdk/server';

import { directorySystemV2 } from './directorySystemV2.ts';
import { directoryUsers } from './directoryUsersV1.ts';

export const directoryUsersV2 = upgradeService({
  branchFrom: directoryUsers,
  version: 2,
  actors: { system: directorySystemV2 },
});
