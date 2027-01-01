import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import * as Effect from 'effect/Effect';

import { adminV2 } from './adminV2.ts';
import { addTeamMemberV1 } from './contracts/addTeamMemberV1.ts';
import { copyAttachmentV1 } from './contracts/copyAttachmentV1.ts';
import { removeTeamMemberV1 } from './contracts/removeTeamMemberV1.ts';
import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { writeBrowserScheduleMarkerV1 } from './contracts/writeBrowserScheduleMarkerV1.ts';
import { memberV2 } from './memberV2.ts';
import { membershipV1 } from './models/membershipV1.ts';
import { messageAttachmentV1 } from './models/messageAttachmentV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { moderatorV1 } from './moderatorV1.ts';

export const teamV2 = makeAggregate({
  definition: defineAggregate({ name: 'team' }),
  version: 2,
  aggregateApiGrants: [
    { aggregateName: 'user', aggregateVersion: 1, methods: ['ownsOriginal'] },
  ],
  models: {
    membership: membershipV1,
    message: messageV1,
    messageAttachment: messageAttachmentV1,
  },
  contracts: {
    addTeamMember: addTeamMemberV1,
    removeTeamMember: removeTeamMemberV1,
    sendMessage: sendMessageV2,
  },
  scheduledContracts: {
    writeBrowserScheduleMarker: writeBrowserScheduleMarkerV1,
  },
  onEvaluatedCommand: ({ command, scheduleCommand }) =>
    command.commandName === 'addTeamMember' &&
    command.outcome._tag === 'Success' &&
    command.operations.some(
      operation =>
        'resourceId' in operation &&
        operation.resourceId === 'mem_user_schedule_trigger',
    )
      ? scheduleCommand(writeBrowserScheduleMarkerV1, {
          key: 'browser-journal',
          at: 0,
          payload: { userId: 'user_schedule_marker' },
        })
      : Effect.void,
  actors: {
    admin: adminV2,
    member: memberV2,
    moderator: moderatorV1,
  },

  external: { copyAttachment: copyAttachmentV1 },
});
