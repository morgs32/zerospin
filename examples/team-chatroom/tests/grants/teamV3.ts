import { upgradeAggregate } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Keep Team's other Actors and grants unchanged.
import { teamV2 } from '../../src/zerospin/teamV2.ts';

import { memberV3 } from './memberV3.ts';

export const teamV3 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 3,
  actors: { member: memberV3 },
  deprecatedContracts: ['sendMessage'],
});
