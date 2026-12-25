import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { addTeamMemberV1 } from './contracts/addTeamMemberV1.ts';
import { removeTeamMemberV1 } from './contracts/removeTeamMemberV1.ts';
import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';

const db = makeQueryDbVersion({
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
});
export const teamSystemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    membership: db.findMany(db.models.membership),
    message: db.findMany(db.models.message),
    messageAttachment: db.findMany(db.models.messageAttachment),
  },
  contracts: {
    addTeamMember: addTeamMemberV1,
    removeTeamMember: removeTeamMemberV1,
    sendMessage: sendMessageV2,
  },
});
