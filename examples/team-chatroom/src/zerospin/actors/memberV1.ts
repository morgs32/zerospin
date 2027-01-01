import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { authentication } from '../authenticate.ts';
import { sendMessageV2 } from '../contracts/sendMessageV2.ts';
import { membershipV1 } from '../models/membershipV1.ts';
import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';
import { messageV1 } from '../models/messageV1.ts';

import { authorizeMember } from './authorizeMember.ts';

const models = {
  membership: membershipV1,
  message: messageV1,
  messageAttachment: messageAttachmentV1,
};

const db = makeQueryDbVersion({ models });
export const memberV1 = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  authentication,
  membership: 'membership',
  db,
  exposedModels: models,
  session: {},
  contracts: { sendMessage: sendMessageV2 },
  authorize: authorizeMember,
  selections: {
    membership: db.findMany(membershipV1),
    message: db.findMany(messageV1),
    messageAttachment: db.findMany(messageAttachmentV1),
  },
});
