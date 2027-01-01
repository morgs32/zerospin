import { upgradeActor, upgradeAggregate } from '@zerospin/sdk/server';

import { teamV2 } from '../../src/zerospin/teamV2.ts';

const memberV3 = upgradeActor({
  from: teamV2.actors.member,
  version: 3,
  membership: null,
});
export const teamV3 = upgradeAggregate({
  branchFrom: teamV2,
  version: 3,
  actors: { member: memberV3 },
});
