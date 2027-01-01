import { upgradeService } from '@zerospin/sdk/server';

import { usersV1 } from '../selection-independent/usersV1.ts';

import { usersV2 } from './usersV2.ts';

export const usersV3 = upgradeService({
  rebuildFrom: usersV2,
  version: 3,
  subscriptions: usersV1.subscriptions,
});
