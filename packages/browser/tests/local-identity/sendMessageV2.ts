import {
  defineServiceContract,
  makeContract,
  makeIdentity,
  primitives,
} from '@zerospin/sdk';
import { Effect, Schema } from 'effect';

import { messageV1 } from './messageV1.ts';

export const member = makeIdentity({
  handle: primitives.text(),
  organizationId: primitives.text(),
});

export const predictions: string[] = [];

export const sendMessageV2 = makeContract({
  definition: defineServiceContract('sendMessage'),
  version: 2,
  payload: {
    id: primitives.id({ abbreviation: 'msg' }),
    senderUserId: member.handle,
    body: primitives.text(),
  },
  result: Schema.String,
  operations: { create: messageV1.operations.create },
  program: ({ payload, operations }) => {
    predictions.push(payload.senderUserId);
    const { id, ...attributes } = payload;
    return operations
      .create({ resourceId: id, attributes })
      .pipe(Effect.as(attributes.senderUserId));
  },
});
