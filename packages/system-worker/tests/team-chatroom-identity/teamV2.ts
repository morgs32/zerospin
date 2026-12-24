import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { addTeamMemberV1 } from './contracts/addTeamMemberV1.ts';
import { copyAttachmentV1 } from './contracts/copyAttachmentV1.ts';
import { finishAttachmentV1 } from './contracts/finishAttachmentV1.ts';
import { removeTeamMemberV1 } from './contracts/removeTeamMemberV1.ts';
import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { memberV2 } from './memberV2.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { moderatorV1 } from './moderatorV1.ts';

export const teamV2 = makeAggregateRelease(defineAggregate({ name: 'team' }), {
  version: 2,
  aggregateApiGrants: [
    { aggregateName: 'user', aggregateVersion: 1, methods: ['ownsOriginal'] },
  ],
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  actors: { member: memberV2, moderator: moderatorV1 },
  system: {
    addTeamMember: addTeamMemberV1,
    removeTeamMember: removeTeamMemberV1,
    sendMessage: sendMessageV2,
  },
  external: { copyAttachment: copyAttachmentV1 },
  contracts: { finishAttachment: finishAttachmentV1 },
});
