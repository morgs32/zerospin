import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberAccountV1 } from './memberAccountV1.ts';
import { memberV2 } from './memberV2.ts';

export const memberAccountV2 = upgradeAggregate({
  version: 2,
  actors: { member: memberV2 },
  rebuildFrom: memberAccountV1,
});
