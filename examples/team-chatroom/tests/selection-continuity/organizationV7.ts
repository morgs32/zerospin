import { upgradeAggregate } from '@zerospin/sdk/server';

import { organization } from '../selection/organizationV1.ts';
import { rebuiltOrganizationV2 } from '../selection/rebuiltOrganizationV2.ts';

export const organizationV7 = upgradeAggregate({
  rebuildFrom: rebuiltOrganizationV2,
  version: 7,
  actors: { member: organization.actors.member },
  subscriptions: organization.subscriptions,
});
