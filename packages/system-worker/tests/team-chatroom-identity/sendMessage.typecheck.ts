import type { IAggregateSession } from '@zerospin/core/aggregateSession/types';
import type { ISystemApi } from '@zerospin/core/systemApi/ISystemApi';
import {
  stageAggregateSessionCommand,
  validateAggregateSessionCommand,
} from '@zerospin/sdk/browser';

import type { memberTeamSession } from './memberTeamSession.ts';
import type { moderatorTeamSession } from './moderatorTeamSession.ts';
import { teamV2 } from './teamV2.ts';

declare const member: IAggregateSession<typeof memberTeamSession>;
declare const moderator: IAggregateSession<typeof moderatorTeamSession>;
declare const api: ISystemApi;

const payload = {
  messageId: 'msg_hello',
  body: 'Hello!',
  attachments: [],
} as const;
const undefinedSender = { ...payload, senderUserId: undefined };
stageAggregateSessionCommand({
  session: member,
  contractName: 'sendMessage',
  // @ts-expect-error A present key with undefined is still caller input.
  payload: undefinedSender,
});
const supplied = { ...payload, senderUserId: 'user_alice' };
stageAggregateSessionCommand({
  session: member,
  contractName: 'sendMessage',
  payload,
});
stageAggregateSessionCommand({
  session: moderator,
  contractName: 'sendMessage',
  payload,
});
stageAggregateSessionCommand({
  session: member,
  contractName: 'sendMessage',
  // @ts-expect-error Even a prebuilt object with the correct sender is forbidden.
  payload: supplied,
});
validateAggregateSessionCommand({
  session: moderator,
  contractName: 'sendMessage',
  // @ts-expect-error Validation and staging expose the same writable fields.
  payload: supplied,
});
api.executeSystemAggregateCommand(teamV2, {
  aggregateId: 'red',
  contractName: 'sendMessage',
  payload: supplied,
});
api.executeSystemAggregateCommand(teamV2, {
  aggregateId: 'red',
  contractName: 'sendMessage',
  // @ts-expect-error The System caller has no Session to supply this field.
  payload,
});
