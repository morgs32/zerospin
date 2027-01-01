import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the actual Team Chatroom releases.
import { system as chatroom } from '../../../../examples/team-chatroom/src/zerospin/system.ts';
import config from '../../../../examples/team-chatroom/zerospin.config.ts';

import { teamV3 } from './teamV3.ts';

export { chatroom };
export const teamV1 = chatroom.aggregates.team.releases[1];
export const userV1 = chatroom.aggregates.user.releases[1];

export const system = makeSystem({
  ...chatroom,
  aggregates: {
    ...chatroom.aggregates,
    team: {
      scheduleDispatcher: teamV3.version,
      releases: { ...chatroom.aggregates.team.releases, 3: teamV3 },
    },
  },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd fixture loads the default config.
export default makeConfig({ system, wrangler: config.wrangler });
