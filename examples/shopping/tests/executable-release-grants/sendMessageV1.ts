import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { inboxMessageV1 } from './inboxMessageV1.ts';

const sendMessage = defineServiceContract('sendMessage');

export function makeSendMessage() {
  return makeContract({
    definition: sendMessage,
    version: 1,
    payload: {
      messageId: primitives.id({ abbreviation: 'imb' }),
      body: primitives.text(),
    },
    operations: { send: inboxMessageV1.operations.create },
    program: ({ operations, payload }) =>
      operations.send({
        resourceId: payload.messageId,
        attributes: { body: payload.body },
      }),
  });
}

export const sendMessageV1 = makeSendMessage();
