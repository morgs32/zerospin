import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { sendMessageV1 } from '../../../../packages/system-worker/tests/aggregate-adapter-failures/replay/sendMessageV1.ts';
import { teamV2 } from '../../../../packages/system-worker/tests/aggregate-adapter-failures/replay/teamV2.ts';

import { memberV4 } from './memberV4.ts';

export const teamV4 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 4,
  actors: { member: memberV4 },
  contracts: { sendMessage: sendMessageV1 },
});
