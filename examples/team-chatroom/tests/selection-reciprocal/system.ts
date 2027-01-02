import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { organizationV1 } from './organizationV1.ts';
import { usersV1 } from './usersV1.ts';

export const system = makeSystem({
  name: 'chatroom',
  aggregates: { organization: { releases: { 1: organizationV1 } } },
  services: { users: { releases: { 1: usersV1 } } },
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads the fixture config.
export default makeConfig({ system });
