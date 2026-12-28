import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

/* oxlint-disable eslint/no-restricted-imports -- Use the same declarations as the selection replay cases. */
import { organization } from '../../../../../examples/team-chatroom/tests/selection/organizationV1.ts';
import { profileService } from '../../../../../examples/team-chatroom/tests/selection/profileServiceV1.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { organizationV2 } from './organizationV2.ts';
import { organizationV3 } from './organizationV3.ts';

export const system = makeSystem({
  name: 'chatroom',
  aggregates: {
    organization: { releases: { 1: organization, 2: organizationV2 } },
  },
  services: { users: { releases: { 1: profileService } } },
});
export const upgraded = makeSystem({
  name: system.name,
  aggregates: {
    organization: {
      releases: { 1: organization, 2: organizationV2, 3: organizationV3 },
    },
  },
  services: system.services,
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads this fixture.
export default makeConfig({ system });
