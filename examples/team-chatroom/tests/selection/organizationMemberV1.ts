import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

/* oxlint-disable eslint/no-restricted-imports -- Reuse Team Chatroom’s membership and message models. */
import { authentication } from '../../src/zerospin/authenticate.ts';
import { membershipV1 } from '../../src/zerospin/models/membershipV1.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { exposed as profile } from './exposedProfileV1.ts';
import { sendMessageV1 } from './sendMessageV1.ts';

const db = sdk.makeQueryDbVersion({
  models: { membership: membershipV1, message: messageV1, profile },
});
export const organizationMemberV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'member' }),
  version: 1,
  authentication,
  db,
  session: {},
  exposedModels: { message: messageV1, profile },
  selections: {
    message: db.findMany(messageV1),
    profile: db.findMany(profile),
  },
  contracts: { sendMessage: sendMessageV1 },
  authorize: props =>
    Effect.gen(function* () {
      const { db, identity } = props;
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: sdk.prefixId(membershipV1, identity.userId) } },
      });
      if (!member) return yield* new server.ActorAccessDenied();
    }),
});
