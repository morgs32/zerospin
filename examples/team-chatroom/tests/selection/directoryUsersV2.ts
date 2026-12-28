import { upgradeService } from '@zerospin/sdk/server';

import { directoryUsers } from './directoryUsersV1.ts';

export const directoryUsersV2 = upgradeService({
  branchFrom: directoryUsers,
  version: 2,
});
