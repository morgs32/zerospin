import { makeAggregate } from '@zerospin/sdk/server';

import { attachmentSubscriptions } from './filesV1.ts';
import { localMessageV1 } from './localMessageV1.ts';
import { organizationAggregate } from './mutualDefinitions.ts';
import { organizationSystemV1 } from './organizationSystemV1.ts';

export const attachmentOrganizationV1 = makeAggregate({
  definition: organizationAggregate,
  version: 1,
  models: { message: localMessageV1 },
  actors: { system: organizationSystemV1 },
  subscriptions: attachmentSubscriptions,
});
