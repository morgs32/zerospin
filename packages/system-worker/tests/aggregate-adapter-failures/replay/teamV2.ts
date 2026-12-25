import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberV2 } from './memberV2.ts';
import { teamSystemV2 } from './teamSystemV2.ts';
import { teamV1 } from './teamV1.ts';

export const teamV2 = upgradeAggregate({
  rebuildFrom: teamV1,
  version: 2,
  actors: { system: teamSystemV2, member: memberV2 },
});
