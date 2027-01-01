import { upgradeService } from '@zerospin/sdk/server';

import { usersV1 } from '../selection-independent/usersV1.ts';

import { recordProfilesV1 } from './recordProfilesV1.ts';
import { usersV2 } from './usersV2.ts';

export const usersV3 = upgradeService({
  rebuildFrom: usersV2,
  version: 3,
  contracts: { recordProfiles: recordProfilesV1 },
  subscriptions: {
    directoryPublisher: usersV1.subscriptions.directoryPublisher,
  },
});
