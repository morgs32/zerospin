import * as server from '@zerospin/sdk/server';

import { adminV1 } from './actors/adminV1.ts';
import { invitationDirectoryV1 } from './actors/invitationDirectoryV1.ts';
import { memberV2 } from './actors/memberV2.ts';
import { teamSystemActorV2 } from './teamSystemActorV2.ts';
import { teamV1 } from './teamV1.ts';

export const teamV2 = server.upgradeAggregate({
  rebuildFrom: teamV1,
  version: 2,
  actors: {
    system: teamSystemActorV2,
    member: memberV2,
    admin: adminV1,
    invitationDirectory: invitationDirectoryV1,
  },
});
