import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { prefixId } from '@zerospin/core/models/prefixId';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { authentication } from '../authenticate.ts';
import { sendMessageV1 } from '../contracts/sendMessageV1.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';
import { messageV1 } from '../models/messageV1.ts';

const models = {
  membership: membershipV1,
  message: messageV1,
  messageAttachment: messageAttachmentV1,
};

const db = makeQueryDbVersion({ models });
export const memberV1 = makeAggregateActorRelease(
  defineAggregateActor({ name: 'member' }),
  {
    version: 1,
    authentication,
    db,
    exposedModels: models,
    contracts: { sendMessage: sendMessageV1 },
    authorize: Effect.fn('member.authorize')(function* ({ db, claims }) {
      const member = db.query.membership
        ?.findFirst({
          where: { id: { eq: prefixId(membershipV1, claims.userId) } },
        })
        .sync();
      if (!member) return yield* makeZerospinError('team-member-not-found');
    }),
    selections: {
      membership: db.query.membership.findMany({}),
      message: db.query.message.findMany({}),
      messageAttachment: db.query.messageAttachment.findMany({}),
    },
  },
);
