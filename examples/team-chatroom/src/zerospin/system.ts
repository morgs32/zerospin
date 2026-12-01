import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { teamV1 } from './teamV1.ts';
import { userV1 } from './userV1.ts';

export const system = makeSystem({
  name: 'team-chatroom',
  services: {},
  aggregates: {
    team: { releases: { 1: teamV1 } },
    user: { releases: { 1: userV1 } },
  },
});
