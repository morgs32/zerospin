import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { addTeamMemberV1 } from './contracts/addTeamMemberV1.ts';
import { removeTeamMemberV1 } from './contracts/removeTeamMemberV1.ts';
import { sendMessageV1 } from './contracts/sendMessageV1.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { teamMemberV1 } from './teamMemberV1.ts';

export const teamV1 = makeAggregateRelease(defineAggregate({ name: 'team' }), {
  version: 1,
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  system: {
    addTeamMember: addTeamMemberV1,
    removeTeamMember: removeTeamMemberV1,
    sendMessage: sendMessageV1,
  },
  actors: { teamMember: teamMemberV1 },
});
