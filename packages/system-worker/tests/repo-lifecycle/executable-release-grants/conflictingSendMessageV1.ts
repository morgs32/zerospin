import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { sendMessage } from './sendMessageV1.ts';

export const conflictingSendMessageV1 = makeContract({
  definition: sendMessage,
  version: 1,
  payload: {},
});
