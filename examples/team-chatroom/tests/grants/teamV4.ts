import { upgradeAggregate } from '@zerospin/sdk/server';

import { memberV4 } from './memberV4.ts';
import { teamV3 } from './teamV3.ts';

export const teamV4 = upgradeAggregate({
  rebuildFrom: teamV3,
  version: 4,
  actors: { member: memberV4 },
});
