import { upgradeAggregate } from '@zerospin/sdk/server';

import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { organization } from './organizationV1.ts';
import { users } from './profileServiceV1.ts';

export const organizationV2 = upgradeAggregate({
  rebuildFrom: organization,
  version: 2,
  subscriptions: {
    memberProfilePublisher: {
      service: users,
      version: 2,
      actor: memberProfilePublisherV1,
    },
  },
});
