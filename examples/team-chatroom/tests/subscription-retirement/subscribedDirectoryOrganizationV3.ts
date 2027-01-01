import { upgradeAggregate } from '@zerospin/sdk/server';

import { subscribedOrganizationV3 } from '../selection/subscribedOrganizationV3.ts';

import { directoryOrganizationV2 } from './directoryOrganizationV2.ts';

export const subscribedDirectoryOrganizationV3 = upgradeAggregate({
  rebuildFrom: directoryOrganizationV2,
  version: 3,
  subscriptions: subscribedOrganizationV3.subscriptions,
});
