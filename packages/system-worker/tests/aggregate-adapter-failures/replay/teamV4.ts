import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberV4 } from './memberV4.ts';
import { sendMessageV1 } from './sendMessageV1.ts';
import { teamV2 } from './teamV2.ts';

export const teamV4 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 4,
  actors: { member: memberV4 },
  contracts: { sendMessage: sendMessageV1 },
});
