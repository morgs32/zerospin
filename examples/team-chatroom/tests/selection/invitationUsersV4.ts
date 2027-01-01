import { upgradeService } from '@zerospin/sdk/server';

import { invitationUsersV3 } from './invitationUsersV3.ts';

export const invitationUsersV4 = upgradeService({
  branchFrom: invitationUsersV3,
  version: 4,
});
