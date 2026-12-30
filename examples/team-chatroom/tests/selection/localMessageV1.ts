import { defineModel, makeModel, primitives } from '@zerospin/sdk';

export const localMessageV1 = makeModel({
  definition: defineModel({ name: 'message', abbreviation: 'lmg' }),
  version: 1,
  attributes: { body: primitives.text() },
  indexes: [],
});
