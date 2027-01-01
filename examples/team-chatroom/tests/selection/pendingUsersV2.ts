import { upgradeService } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Repin the bundled Users release. */
import { team } from '../../src/zerospin/team.ts';
import { usersV1 } from '../../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { invitationPublisherV2 } from './invitationPublisherV2.ts';

export const pendingUsersV2 = upgradeService({
  rebuildFrom: usersV1,
  version: 2,
  subscriptions: {
    invitationPublisher: {
      aggregate: team,
      version: 3,
      actor: invitationPublisherV2,
    },
  },
});
