import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { teamV2 } from '../selection-independent/teamV2.ts';
import { usersV1 } from '../selection-independent/usersV1.ts';
import { organization } from '../selection/organizationV1.ts';
import { rebuiltOrganizationV2 } from '../selection/rebuiltOrganizationV2.ts';
import { rebuiltOrganizationV3 } from '../selection/rebuiltOrganizationV3.ts';

import { organizationV7 } from './organizationV7.ts';
import { usersV2 } from './usersV2.ts';
import { usersV3 } from './usersV3.ts';

export const system = makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: {
      releases: {
        1: organization,
        2: rebuiltOrganizationV2,
        3: rebuiltOrganizationV3,
        7: organizationV7,
      },
    },
    team: { releases: { 2: teamV2 } },
  },
  services: {
    users: { releases: { 1: usersV1, 2: usersV2, 3: usersV3 } },
  },
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads this fixture config.
export default makeConfig({ system });
