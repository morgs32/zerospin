import {
  defineServiceContract,
  makeContract,
  makeIdentity,
  primitives,
} from '@zerospin/sdk/browser';
import { Effect, Schema } from 'effect';

export const member = makeIdentity({
  handle: primitives.text(),
  organizationId: primitives.text(),
});

export const predictions: string[] = [];

export const sendMessageV2 = makeContract({
  definition: defineServiceContract('sendMessage'),
  version: 2,
  payload: { senderUserId: member.handle, body: primitives.text() },
  result: Schema.String,
  program: ({ payload }) => {
    predictions.push(payload.senderUserId);
    return Effect.succeed(payload.senderUserId);
  },
});
