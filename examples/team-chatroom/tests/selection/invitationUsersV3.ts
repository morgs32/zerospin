import { upgradeService } from '@zerospin/sdk/server';

import { usersV2 } from './usersV2.ts';

export const invitationUsersV3 = upgradeService({
  branchFrom: usersV2,
  version: 3,
});
