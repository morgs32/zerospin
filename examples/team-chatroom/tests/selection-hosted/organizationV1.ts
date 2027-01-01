import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- The Organization owns Team Chatroom’s member and message rows. */
import { addTeamMemberV1 } from '../../src/zerospin/contracts/addTeamMemberV1.ts';
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
import { exposed as profile } from '../selection/exposedProfileV1.ts';
import { memberProfilePublisherV1 } from '../selection/memberProfilePublisherV1.ts';
import { organizationMemberV1 } from '../selection/organizationMemberV1.ts';
import { users } from '../selection/profileServiceV1.ts';

/* oxlint-enable eslint/no-restricted-imports */
import { aggregateReadinessViewerV1 } from './aggregateReadinessViewerV1.ts';

export const organization = server.makeAggregate({
  definition: sdk.defineAggregate({ name: 'organization' }),
  version: 1,
  models: { membership: membershipV1, message: messageV1 },
  contracts: { addTeamMember: addTeamMemberV1 },
  actors: {
    member: organizationMemberV1,
    readinessViewer: aggregateReadinessViewerV1,
  },
  api: {
    profiles: {
      input: Schema.Literal('all'),
      execute: db => db.findMany(profile, { orderBy: { id: 'asc' } }),
    },
  },
  subscriptions: {
    memberProfilePublisher: {
      service: users,
      version: 1,
      actor: memberProfilePublisherV1,
    },
  },
});
