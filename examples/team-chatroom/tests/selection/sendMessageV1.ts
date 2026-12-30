import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

/* oxlint-disable eslint/no-restricted-imports -- Use the bundled message shape and verified sender. */
import { memberIdentity } from '../../src/zerospin/memberIdentity.ts';
import { message } from '../../src/zerospin/models/message.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { exposed as profile } from './exposedProfileV1.ts';

export const sendMessageV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('sendMessage'),
  version: 1,
  payload: {
    messageId: sdk.modelId({ model: message }),
    senderUserId: memberIdentity.userId,
    body: sdk.primitives.text(),
  },
  failures: {
    usernameRequired: sdk.ContractError.schema({ code: 'username-required' }),
  },
  models: { profile: { model: profile, fields: ['username'] } },
  guard: Effect.fn('sendMessage.guard')(function* (props) {
    const { db, failures, payload } = props;
    const sender = yield* db.findFirst(profile, {
      where: { id: { eq: sdk.prefixId(profile, payload.senderUserId) } },
    });
    if (!sender?.username) {
      return yield* failures.usernameRequired.make({
        message: 'Your username isn’t available in this organization yet.',
      });
    }
  }),
  operations: { createMessage: messageV1.operations.create },
  program: Effect.fn('sendMessage')(function* (props) {
    const { payload, operations } = props;
    const { messageId, senderUserId, body } = payload;
    yield* operations.createMessage({
      resourceId: messageId,
      attributes: { senderUserId, body },
    });
  }),
});
