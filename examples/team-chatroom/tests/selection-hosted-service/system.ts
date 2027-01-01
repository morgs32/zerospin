import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk/server';

import { teamV2 } from '../selection-independent/teamV2.ts';
import { usersV1 } from '../selection-independent/usersV1.ts';
import { usersV2 } from '../selection-independent/usersV2.ts';

export const system = makeSystem({
  name: 'chatroom',
  aggregates: { team: { releases: { 2: teamV2 } } },
  services: { users: { releases: { 1: usersV1, 2: usersV2 } } },
});

export function pinnedOlderConfig() {
  return makeConfig({
    system: { ...system, services: { users: { releases: { 1: usersV1 } } } },
  });
}

// oxlint-disable-next-line import/no-default-export -- Workerd loads this fixture config.
export default makeConfig({ system });
