import { upgradeAggregate } from '@zerospin/sdk/server';

import { organization } from './organizationV1.ts';

export const rebuiltOrganizationV2 = upgradeAggregate({
  rebuildFrom: organization,
  version: 2,
  subscriptions: { memberProfilePublisher: null },
  actors: { member: null, readinessViewer: null },
  endSupport: ['sendMessage'],
  api: { profiles: null },
});
