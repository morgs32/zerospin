import { makeService } from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Use the owning example declarations in the fixture. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { team } from '../../src/zerospin/team.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { directoryPublisherV1 } from '../selection/directoryPublisherV1.ts';
import { memberProfilePublisherV1 } from '../selection/memberProfilePublisherV1.ts';
import { users } from '../selection/profileServiceV1.ts';
import { profile } from '../selection/profileV1.ts';

import { saveProfilesV1 } from './saveProfilesV1.ts';
import { serviceReadinessViewerV1 } from './serviceReadinessViewerV1.ts';

export const usersV1 = makeService({
  definition: users,
  version: 1,
  models: { profile },
  contracts: { saveProfiles: saveProfilesV1 },
  api: {
    memberships: {
      input: Schema.Literal('all'),
      execute: db => db.findMany(membershipV1, { orderBy: { id: 'asc' } }),
    },
  },
  actors: {
    memberProfilePublisher: memberProfilePublisherV1,
    readinessViewer: serviceReadinessViewerV1,
  },
  subscriptions: {
    directoryPublisher: {
      aggregate: team,
      version: 2,
      actor: directoryPublisherV1,
    },
  },
});
