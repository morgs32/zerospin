import { upgradeService } from '@zerospin/core/service/make/makeService';

import { usersV1 } from './usersV1.ts';

export const usersV2 = upgradeService({
  version: 2,
  rebuildFrom: usersV1,
});
