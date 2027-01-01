import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { system as chatroom } from '../../src/zerospin/system.ts';
import config from '../../zerospin.config.ts';

import { teamV3 } from './teamV3.ts';
import { teamV4 } from './teamV4.ts';

export const system = makeSystem({
  name: chatroom.name,
  services: chatroom.services,
  aggregates: {
    ...chatroom.aggregates,
    team: {
      scheduleDispatchers: { member: 3, teamDigest: 3 },
      releases: { ...chatroom.aggregates.team.releases, 3: teamV3, 4: teamV4 },
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias loads the application's releases and the test releases.
export default makeConfig({ system, wrangler: config.wrangler });
