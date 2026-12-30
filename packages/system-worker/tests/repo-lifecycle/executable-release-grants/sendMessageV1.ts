import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

export const sendMessage = defineServiceContract('sendMessage');

export const sendMessageV1 = makeContract({
  definition: sendMessage,
  version: 1,
  payload: {},
});
