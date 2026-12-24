import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { teamV2 } from './teamV2.ts';
import { userV1 } from './userV1.ts';

export const system = makeSystem({
  name: 'team-chatroom',
  aggregates: {
    team: { releases: { 2: teamV2 } },
    user: { releases: { 1: userV1 } },
  },
  services: {},
});

// oxlint-disable-next-line import/no-default-export -- The workerd fixture loads the default config.
export default makeConfig({ system });
