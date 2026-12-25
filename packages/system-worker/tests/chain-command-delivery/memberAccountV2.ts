import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberAccountV1 } from './memberAccountV1.ts';
import { member } from './memberV1.ts';

export const memberAccountV2 = upgradeAggregate({
  version: 2,
  actors: { member },
  rebuildFrom: memberAccountV1,
});
