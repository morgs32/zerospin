import { upgradeAggregate } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise two selections of the same Team commands.
import { teamV2 } from '../../src/zerospin/teamV2.ts';

import { directory } from './directoryV1.ts';

export const dualPublisherTeamV3 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 3,
  actors: { directory },
});
