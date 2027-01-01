import type { IRecordingOperations } from '@zerospin/core/contracts/operationDefinition';
import type { IProjectedReadModels } from '@zerospin/core/contracts/readProjection';
import type { IContractInput } from '@zerospin/core/contracts/types';
import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

/* oxlint-disable eslint/no-restricted-imports -- Use the bundled message shape and verified sender. */
import { memberIdentity } from '../../src/zerospin/memberIdentity.ts';
import { message } from '../../src/zerospin/models/message.ts';
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { exposed as profile } from './exposedProfileV1.ts';

const payload = {
  messageId: sdk.modelId({ model: message }),
  senderUserId: memberIdentity.userId,
  body: sdk.primitives.text(),
} as const;
const failures = {
  usernameRequired: sdk.ContractError.schema({ code: 'username-required' }),
};
const models = { profile: { model: profile, fields: ['username'] } } as const;
const operations = { createMessage: messageV1.operations.create };

export const requireUsername = Effect.fn('requireUsername')(function* (
  props: IContractInput<
    typeof payload,
    IProjectedReadModels<typeof models>,
    typeof failures
  >,
) {
  const { db, failures, payload } = props;
  const sender = yield* db.findFirst(profile, {
    where: { id: { eq: sdk.prefixId(profile, payload.senderUserId) } },
  });
  if (!sender?.username) {
    return yield* failures.usernameRequired.make({
      message: 'Your username isn’t available in this organization yet.',
    });
  }
});

export const createMessage = Effect.fn('createMessage')(function* (props: {
  payload: IContractInput<typeof payload>['payload'];
  operations: IRecordingOperations<typeof operations>;
}) {
  const { payload, operations } = props;
  const { messageId, senderUserId, body } = payload;
  yield* operations.createMessage({
    resourceId: messageId,
    attributes: { senderUserId, body },
  });
});

export const sendMessageV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('sendMessage'),
  version: 1,
  payload,
  failures,
  models,
  guard: requireUsername,
  operations,
  program: createMessage,
});
