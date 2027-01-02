import { makeAggregate } from '@zerospin/sdk/server';

/* oxlint-disable eslint/no-restricted-imports -- Use the owning example declarations in the fixture. */
import { team } from '../../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { addMembersV1 } from './addMembersV1.ts';
import { directoryPublisherV1 } from './directoryPublisherV1.ts';
import { membershipV1 } from './membershipV1.ts';

export const teamV2 = makeAggregate({
  definition: team,
  version: 2,
  models: { membership: membershipV1 },
  actors: { directoryPublisher: directoryPublisherV1 },
  contracts: { addMembers: addMembersV1 },
});
