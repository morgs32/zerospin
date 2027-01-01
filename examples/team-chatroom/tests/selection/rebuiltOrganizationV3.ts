import { upgradeAggregate } from '@zerospin/sdk/server';

import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { organizationMemberV1 } from './organizationMemberV1.ts';
import { users } from './profileServiceV1.ts';
import { rebuiltOrganizationV2 } from './rebuiltOrganizationV2.ts';

export const rebuiltOrganizationV3 = upgradeAggregate({
  rebuildFrom: rebuiltOrganizationV2,
  version: 3,
  actors: { member: organizationMemberV1 },
  subscriptions: {
    memberProfilePublisher: {
      service: users,
      version: 1,
      actor: memberProfilePublisherV1,
    },
  },
});
