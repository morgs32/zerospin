import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

/* oxlint-disable eslint/no-restricted-imports -- Reuse the actual invitation release and its exact dependencies. */
import { teamV1 } from '../../src/zerospin/teamV1.ts';
import { teamV2 } from '../../src/zerospin/teamV2.ts';
import { usersV1 } from '../../src/zerospin/usersV1.ts';
import { userV1 } from '../../src/zerospin/userV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

export const system = makeSystem({
  name: 'team-chatroom',
  services: { users: { releases: { 1: usersV1 } } },
  aggregates: {
    team: { scheduleDispatcher: 2, releases: { 1: teamV1, 2: teamV2 } },
    user: { releases: { 1: userV1 } },
  },
});

// oxlint-disable-next-line import/no-default-export -- Workerd loads the behavior config.
export default makeConfig({ system });
