import { upgradeAggregate } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the bundled Team commands on a new source release.
import { teamV2 } from '../../src/zerospin/teamV2.ts';

import { invitationPublisherV2 } from './invitationPublisherV2.ts';

export const pendingTeamV3 = upgradeAggregate({
  rebuildFrom: teamV2,
  version: 3,
  actors: { invitationPublisher: invitationPublisherV2 },
});
