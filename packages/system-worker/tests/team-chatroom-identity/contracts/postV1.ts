import {
  ContractError,
  defineAggregateContract,
  makeContract,
  modelId,
  primitives,
} from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { chatIdentity } from '../identities.ts';
import { message } from '../models/message.ts';
import { messageV1 } from '../models/messageV1.ts';

export const postV1 = makeContract({
  definition: defineAggregateContract('post'),
  version: 1,
  payload: {
    messageId: modelId({ model: message }),
    senderUserId: chatIdentity.userId,
    body: primitives.text(),
  },
  failures: {
    empty: ContractError.schema({ code: 'empty-message' }),
    tooLong: ContractError.schema({ code: 'message-too-long' }),
  },
  models: { message: { model: messageV1, fields: ['body', 'senderUserId'] } },
  operations: { createMessage: messageV1.operations.create },
  program: Effect.fn(function* ({
    payload: { messageId, senderUserId, body },
    operations,
    failures,
  }) {
    if (!body) return yield* failures.empty.make({ message: 'Empty message.' });
    yield* operations.createMessage({
      resourceId: messageId,
      attributes: { senderUserId, body },
    });
  }),
});
