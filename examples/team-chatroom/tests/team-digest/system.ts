import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import config from '../../zerospin.config.ts';

import { digestServiceV1 } from './digestServiceV1.ts';
import { teamV3 } from './teamV3.ts';
import { teamV4 } from './teamV4.ts';

const chatroom = config.system;
export const system = makeSystem({
  name: chatroom.name,
  services: {
    ...chatroom.services,
    'digest-service': {
      scheduleDispatcher: 1,
      releases: { 1: digestServiceV1 },
    },
  },
  aggregates: {
    ...chatroom.aggregates,
    team: {
      scheduleDispatcher: 3,
      releases: { ...chatroom.aggregates.team.releases, 3: teamV3, 4: teamV4 },
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias loads the application's releases and the test releases.
export default makeConfig({ system, wrangler: config.wrangler });
