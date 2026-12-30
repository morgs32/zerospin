import type { IAggregateSession } from '@zerospin/core/aggregateSession/types';
import {
  stageAggregateSessionCommand,
  validateAggregateSessionCommand,
} from '@zerospin/sdk';
import { makeSystemApi } from '@zerospin/sdk/server';

import { reservationsV1 } from '../native-system-api/reservationsV1.ts';

import type { memberTeamSession } from './memberTeamSession.ts';
import type { moderatorTeamSession } from './moderatorTeamSession.ts';
import { teamV2 } from './teamV2.ts';

declare const member: IAggregateSession<typeof memberTeamSession>;
declare const moderator: IAggregateSession<typeof moderatorTeamSession>;
const api = makeSystemApi({
  url: 'https://instance.test',
  secretKey: 'sk_dev',
});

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
const team = api.getAggregateApi(teamV2, 'red');
team.sendMessage(supplied);
// @ts-expect-error System must supply a complete payload.
team.sendMessage(payload);
// @ts-expect-error Trusted commands are addressed directly.
void team.actors.system;
// @ts-expect-error The external copy implementation has no trusted grant.
void team.copyAttachment;
// @ts-expect-error The attachment continuation has no trusted grant.
void team.finishAttachment;
const direct = team.actors.member({
  identity: { userId: 'user_alice' },
  claims: {},
});
direct.sendMessage(payload);
team.actors.member({
  identity: { userId: 'user_alice' },
  // @ts-expect-error A member has no policy claims.
  claims: { admin: true },
});
// @ts-expect-error A direct member also cannot supply the sender.
direct.sendMessage(supplied);
team.actors.moderator({
  // @ts-expect-error The moderator requires an organization as well as a user.
  identity: { userId: 'user_bob' },
  claims: { role: 'moderator' },
});
// @ts-expect-error The Actor only grants sendMessage.
direct.addTeamMember({ userId: 'user_bob' });
// @ts-expect-error An Aggregate binding requires an ID.
api.getAggregateApi(teamV2);
const service = api.getServiceApi(reservationsV1);
service.queries.countReservations('all');
// @ts-expect-error Only authored methods are available.
service.queries.findAll();
const operator = service.actors.operator({
  identity: { userId: 'alice' },
  claims: { department: 'finance' },
  expiresAt: 123,
});
operator.createReservation({ reservationId: 'rsv_one', expiresAt: 100 });
// @ts-expect-error The trusted API accepts facts only.
service.actors.operator({ credentials: { passcode: 2468 } });
// @ts-expect-error A Service has no Aggregate address.
api.getServiceApi(reservationsV1, 'red');
