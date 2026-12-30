import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberV2 } from './memberV2.ts';
import { sendMessageV2 } from './sendMessageV2.ts';
import { teamV1 } from './teamV1.ts';

export const teamV2 = upgradeAggregate({
  rebuildFrom: teamV1,
  version: 2,
  actors: { member: memberV2 },
  contracts: { sendMessage: sendMessageV2 },
});
