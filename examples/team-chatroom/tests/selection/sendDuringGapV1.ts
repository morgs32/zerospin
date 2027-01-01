import * as sdk from '@zerospin/sdk';

// oxlint-disable-next-line eslint/no-restricted-imports -- The fixture writes Team Chatroom's message model.
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';

import { createMessage, sendMessageV1 } from './sendMessageV1.ts';

export const sendDuringGapV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('sendDuringGap'),
  version: 1,
  payload: sendMessageV1.payload,
  operations: { createMessage: messageV1.operations.create },
  program: createMessage,
});
