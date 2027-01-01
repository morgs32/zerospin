import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { teamV1 } from './teamV1.ts';
import { teamV2 } from './teamV2.ts';
import { usersV1 } from './usersV1.ts';
import { userV1 } from './userV1.ts';

export const system = makeSystem({
  name: 'team-chatroom',
  services: { users: { releases: { 1: usersV1 } } },
  aggregates: {
    team: { scheduleDispatcher: 2, releases: { 1: teamV1, 2: teamV2 } },
    user: { releases: { 1: userV1 } },
  },
});
