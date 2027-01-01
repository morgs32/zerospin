import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { sendMessageV1 } from './sendMessageV1.ts';

export const chatIdentity = makeIdentity({
  userId: primitives.text(),
  organizationId: primitives.text(),
});
export const sendMessageV2 = upgradeContract({
  from: sendMessageV1,
  version: 2,
  payload: {
    organizationId: chatIdentity.organizationId,
    senderUserId: chatIdentity.userId,
    submittedBy: primitives.text({ nullable: true }),
  },
  up: input => {
    const { payload, identity } = input;
    if (identity === undefined && Object.hasOwn(input, 'identity')) {
      throw new Error('Trusted replay must receive only the payload');
    }
    if (payload.sender === 'outside') return AdapterRefused;
    const submittedBy = identity
      ? Schema.decodeUnknownSync(Schema.String)(identity.userId)
      : null;
    return {
      organizationId: 'staff',
      sender: payload.sender,
      senderUserId:
        payload.sender === 'disagree'
          ? 'other'
          : (submittedBy ?? payload.sender),
      submittedBy,
    };
  },
  down: ({ payload, identity }) => {
    if (identity) Schema.decodeUnknownSync(Schema.String)(identity.accountId);
    return { sender: payload.sender };
  },
  program: ({ operations, payload }) =>
    operations
      .send({
        resourceId: `rpl_message_${payload.senderUserId}`,
        attributes: {
          observation: JSON.stringify({
            sender: payload.sender,
            submittedBy: payload.submittedBy,
          }),
        },
      })
      .pipe(Effect.as(payload.senderUserId)),
});
