import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Use the bundled release registry for the activation fixture.
import { system as chatroom } from '../../src/zerospin/system.ts';
import config from '../../zerospin.config.ts';

import { teamV3 } from './teamV3.ts';

export const system = makeSystem({
  name: chatroom.name,
  services: chatroom.services,
  aggregates: {
    ...chatroom.aggregates,
    team: {
      ...chatroom.aggregates.team,
      releases: { ...chatroom.aggregates.team.releases, 3: teamV3 },
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias loads the application's releases and the test branch.
export default makeConfig({ system, wrangler: config.wrangler });
