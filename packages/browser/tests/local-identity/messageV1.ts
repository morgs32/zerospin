import { defineModel, makeModel, primitives } from '@zerospin/sdk';

export const messageV1 = makeModel({
  definition: defineModel({ name: 'message', abbreviation: 'msg' }),
  version: 1,
  attributes: {
    senderUserId: primitives.text(),
    body: primitives.text(),
  },
  indexes: [],
});
