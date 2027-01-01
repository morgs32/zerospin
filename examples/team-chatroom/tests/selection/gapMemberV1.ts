import { makeQueryDbVersion, prefixId } from '@zerospin/sdk';
import {
  ActorAccessDenied,
  defineAggregateActor,
  makeActor,
} from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

/* oxlint-disable eslint/no-restricted-imports -- The fixture uses Team Chatroom membership and messages. */
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { organizationMemberV1 } from './organizationMemberV1.ts';
import { refreshMembershipV1 } from './refreshMembershipV1.ts';
import { sendDuringGapV1 } from './sendDuringGapV1.ts';

const db = makeQueryDbVersion({
  models: { membership: membershipV1, message: messageV1 },
});

export const gapMemberV1 = makeActor({
  definition: defineAggregateActor({ name: 'gapMember' }),
  version: 1,
  authentication: organizationMemberV1.authentication,
  db,
  selections: {
    message: db.findMany(messageV1),
    membership: db.findMany(membershipV1),
  },
  contracts: {
    sendDuringGap: sendDuringGapV1,
    refreshMembership: refreshMembershipV1,
  },
  authorize: ({ db, identity }) =>
    Effect.gen(function* () {
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: prefixId(membershipV1, identity.userId) } },
      });
      if (!member) return yield* new ActorAccessDenied();
    }),
});
