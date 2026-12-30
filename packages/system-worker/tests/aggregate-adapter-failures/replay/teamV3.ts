import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberV3 } from './memberV3.ts';
import { teamV2 } from './teamV2.ts';

export const teamV3 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 3,
  actors: { member: memberV3 },
});
