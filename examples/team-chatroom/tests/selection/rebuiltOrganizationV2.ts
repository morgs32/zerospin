import { upgradeAggregate } from '@zerospin/sdk/server';

import { gapMemberV1 } from './gapMemberV1.ts';
import { organization } from './organizationV1.ts';

export const rebuiltOrganizationV2 = upgradeAggregate({
  rebuildFrom: organization,
  version: 2,
  subscriptions: { memberProfilePublisher: null },
  actors: { member: null, readinessViewer: null, gapMember: gapMemberV1 },
  endSupport: ['sendMessage'],
  api: { profiles: null },
});
