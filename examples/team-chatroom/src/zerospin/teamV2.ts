import * as server from '@zerospin/sdk/server';

import { adminV1 } from './actors/adminV1.ts';
import { invitationPublisherV1 } from './actors/invitationPublisherV1.ts';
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
    invitationPublisher: invitationPublisherV1,
  },
});
