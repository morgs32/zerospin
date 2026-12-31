import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { organization } from '../selection/organizationV1.ts';
import { organizationV2 } from '../subscription-retirement/organizationV2.ts';

import { teamV2 } from './teamV2.ts';
import { usersV1 } from './usersV1.ts';
import { usersV2 } from './usersV2.ts';

export const system = makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: { releases: { 1: organization, 2: organizationV2 } },
    team: { releases: { 2: teamV2 } },
  },
  services: { users: { releases: { 1: usersV1, 2: usersV2 } } },
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads the fixture config.
export default makeConfig({ system });
