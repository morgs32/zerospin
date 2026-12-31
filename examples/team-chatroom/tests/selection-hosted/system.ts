import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { teamV2 } from '../selection-independent/teamV2.ts';
import { usersV1 } from '../selection-independent/usersV1.ts';
import { usersV2 } from '../selection-independent/usersV2.ts';
import { organization } from '../selection/organizationV1.ts';

import { organizationV2 } from './organizationV2.ts';

export const system = makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: { releases: { 1: organization, 2: organizationV2 } },
    team: { releases: { 2: teamV2 } },
  },
  services: { users: { releases: { 1: usersV1, 2: usersV2 } } },
});

export function pinnedOlderConfig() {
  return makeConfig({
    system: {
      ...system,
      aggregates: {
        ...system.aggregates,
        organization: { releases: { 1: organization } },
      },
    },
  });
}

// oxlint-disable-next-line import/no-default-export -- Workerd loads this fixture config.
export default makeConfig({ system });
