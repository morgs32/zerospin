import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';

import { message, sendMessage } from './message';
export const teamSession = makeAggregateSessionDefinition({
  systemName: 'team-chat',
  sessionName: 'teamChat',
  aggregateName: 'team',
  aggregateVersion: 1,
  actorName: 'teamMember',
  actorVersion: 1,
  models: { message },
  contracts: { sendMessage },
});
