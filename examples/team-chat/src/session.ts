import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';

import { messageV2, removeAttachment, sendMessageV2 } from './messageV2.ts';
export const teamSession = makeAggregateSessionDefinition({
  systemName: 'team-chat',
  sessionName: 'teamChat',
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'teamMember',
  actorVersion: 2,
  models: { message: messageV2 },
  contracts: { removeAttachment, sendMessage: sendMessageV2 },
});
