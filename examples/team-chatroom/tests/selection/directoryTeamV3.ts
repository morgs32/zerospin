import { upgradeAggregate } from '@zerospin/sdk/server';

import { directoryTeamV2 } from './directoryTeamV2.ts';

export const directoryTeamV3 = upgradeAggregate({
  branchFrom: directoryTeamV2,
  version: 3,
});
