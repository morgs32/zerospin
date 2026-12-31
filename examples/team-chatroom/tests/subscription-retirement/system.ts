import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { organization } from '../selection/organizationV1.ts';
import { profileService } from '../selection/profileServiceV1.ts';

import { organizationV2 } from './organizationV2.ts';

export const system = makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: { releases: { 1: organization, 2: organizationV2 } },
  },
  services: { users: { releases: { 1: profileService } } },
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads the scenario config.
export default makeConfig({ system });
