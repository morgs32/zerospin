import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import {
  defineAggregateContract,
  defineServiceContract,
  makeContract,
  prefixId,
  primitives,
} from '@zerospin/sdk';
import {
  makeAggregate,
  makeService,
  makeSystem,
  upgradeAggregate,
  upgradeService,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

/* oxlint-disable eslint/no-restricted-imports -- Reuse the Team Chatroom subscription declarations and models. */
import { membershipV1 } from '../../../../../examples/team-chatroom/src/zerospin/models/membershipV1.ts';
import { teamInvitationV1 } from '../../../../../examples/team-chatroom/src/zerospin/models/teamInvitationV1.ts';
import { team } from '../../../../../examples/team-chatroom/src/zerospin/team.ts';
import { directoryPublisherV1 } from '../../../../../examples/team-chatroom/tests/selection/directoryPublisherV1.ts';
import { memberProfilePublisherV1 } from '../../../../../examples/team-chatroom/tests/selection/memberProfilePublisherV1.ts';
import { organization } from '../../../../../examples/team-chatroom/tests/selection/organizationV1.ts';
import { users } from '../../../../../examples/team-chatroom/tests/selection/profileServiceV1.ts';
import { profile } from '../../../../../examples/team-chatroom/tests/selection/profileV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

const addMembers = makeContract({
  definition: defineAggregateContract('addMembers'),
  version: 1,
  payload: {},
  operations: { create: membershipV1.operations.create },
  program: Effect.fn('addMembers')(function* ({ operations }) {
    for (const userId of ['alice', 'bob']) {
      yield* operations.create({
        resourceId: prefixId(membershipV1, userId),
        attributes: { userId },
      });
    }
  }),
});

const saveProfiles = makeContract({
  definition: defineServiceContract('saveProfiles'),
  version: 1,
  payload: { organizationId: primitives.text() },
  operations: { create: profile.operations.create },
  program: Effect.fn('saveProfiles')(function* ({ operations, payload }) {
    for (const [userId, username] of [
      ['alice', 'Alice'],
      ['bob', 'Bob'],
    ] as const) {
      yield* operations.create({
        resourceId: prefixId(profile, userId),
        attributes: { organizationId: payload.organizationId, username },
      });
    }
  }),
});

export { organization };
export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
});
export const teamV2 = makeAggregate({
  definition: team,
  version: 2,
  models: { membership: membershipV1, teamInvitation: teamInvitationV1 },
  actors: { directoryPublisher: directoryPublisherV1 },
  contracts: { addMembers },
});
export const usersV1 = makeService({
  definition: users,
  version: 1,
  models: { profile },
  contracts: { saveProfiles },
  actors: { memberProfilePublisher: memberProfilePublisherV1 },
  subscriptions: {
    directoryPublisher: {
      aggregate: team,
      version: 2,
      actor: directoryPublisherV1,
    },
  },
});
export const usersV2 = upgradeService({ branchFrom: usersV1, version: 2 });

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
