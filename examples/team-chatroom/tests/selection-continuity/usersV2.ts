import { upgradeService } from '@zerospin/sdk/server';

import { usersV1 } from '../selection-independent/usersV1.ts';

export const usersV2 = upgradeService({
  rebuildFrom: usersV1,
  version: 2,
  subscriptions: { directoryPublisher: null },
  actors: { readinessViewer: null },
  api: { memberships: null },
});
