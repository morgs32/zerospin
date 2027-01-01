import { upgradeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- This subscription pins the owning Team declaration.
import { team } from '../../src/zerospin/team.ts';
import { teamV2 } from '../selection-independent/teamV2.ts';

import { searchV1 } from './searchV1.ts';

export const searchV3 = upgradeService({
  rebuildFrom: searchV1,
  version: 3,
  subscriptions: {
    directoryPublisher: {
      aggregate: team,
      version: 2,
      actor: teamV2.actors.directoryPublisher,
    },
  },
});
