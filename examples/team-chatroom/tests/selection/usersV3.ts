import { upgradeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Repin the inherited subscription to the next Team release.
import { team } from '../../src/zerospin/team.ts';

import { teamV3 } from './teamV3.ts';
import { usersV2 } from './usersV2.ts';

export const usersV3 = upgradeService({
  rebuildFrom: usersV2,
  version: 3,
  subscriptions: {
    invitationPublisher: {
      aggregate: team,
      version: 3,
      actor: teamV3.actors.invitationPublisher,
    },
  },
});
