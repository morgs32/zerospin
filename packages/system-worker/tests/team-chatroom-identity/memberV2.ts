import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { prefixId } from '@zerospin/core/models/prefixId';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { chatIdentity } from './identities.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';

const models = {
  membership: membershipV1,
  message: messageV1,
  messageAttachment: messageAttachmentV1,
};
const db = makeQueryDbVersion({ models });

export const memberV2 = makeAggregateActorRelease(
  defineAggregateActor({ name: 'member' }),
  {
    version: 2,
    authentication: {
      identity: chatIdentity,
      credentialsSchema: Schema.Struct({ token: Schema.String }),
      authenticate: Effect.fn('member.authenticate')(function* (props) {
        const { credentials } = props;
        if (credentials.token !== 'alice-member') {
          return yield* makeZerospinError('member-token-invalid');
        }
        return { identity: { userId: 'user_alice' }, claims: {} };
      }),
    },
    authorize: Effect.fn('member.authorize')(function* (props) {
      const { db, identity } = props;
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: prefixId(membershipV1, identity.userId) } },
      });
      if (!member) return yield* new SessionAccessDenied();
    }),
    db,
    exposedModels: models,
    selections: {
      membership: db.findMany(membershipV1),
      message: db.findMany(messageV1),
      messageAttachment: db.findMany(messageAttachmentV1),
    },
    contracts: { sendMessage: sendMessageV2 },
  },
);
