import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberAccountV2 } from './memberAccountV2.ts';
import { memberV3 } from './memberV3.ts';

export const memberAccountV3 = upgradeAggregate({
  version: 3,
  actors: { member: memberV3 },
  rebuildFrom: memberAccountV2,
});
