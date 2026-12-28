import { upgradeService } from '@zerospin/sdk/server';

import { profileService } from './profileServiceV1.ts';

export const profileServiceV2 = upgradeService({
  branchFrom: profileService,
  version: 2,
});
