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
    sender: null,
    organizationId: chatIdentity.organizationId,
    senderUserId: chatIdentity.userId,
  },
  up: ({ payload, history }) =>
    Effect.gen(function* () {
      const facts = history
        ? yield* history.facts({
            identity: makeIdentity({ accountId: primitives.text() }),
            claimsSchema: Schema.Struct({ role: Schema.String }),
          })
        : undefined;
      return {
        organizationId: 'staff',
        senderUserId: facts?.identity.accountId ?? payload.sender,
      };
    }),
  down: ({ payload, history }) =>
    Effect.gen(function* () {
      const facts = history
        ? yield* history.facts({
            identity: chatIdentity,
            claimsSchema: Schema.Struct({ badge: Schema.String }),
          })
        : undefined;
      return {
        sender: facts?.identity.userId ?? payload.senderUserId,
      };
    }),
  program: ({ operations, payload }) =>
    operations
      .send({
        resourceId: `rpl_message_${payload.senderUserId}`,
        attributes: { observation: payload.senderUserId },
      })
      .pipe(Effect.as(payload.senderUserId)),
});
