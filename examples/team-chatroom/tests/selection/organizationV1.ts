import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- The Organization owns Team Chatroom’s member and message rows. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { aggregateReadinessViewerV1 } from '../selection-hosted/aggregateReadinessViewerV1.ts';

import { exposed as profile } from './exposedProfileV1.ts';
import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';
import { organizationMemberV1 } from './organizationMemberV1.ts';
import { users } from './profileServiceV1.ts';

export const organizationDefinition = sdk.defineAggregate({
  name: 'organization',
});

export const organization = server.makeAggregate({
  definition: organizationDefinition,
  version: 1,
  models: { membership: membershipV1, message: messageV1 },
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
