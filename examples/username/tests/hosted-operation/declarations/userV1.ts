import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const userV1 = makeModel({
  definition: defineModel({ name: 'user', abbreviation: 'usr' }),
  version: 1,
  attributes: {
    aggregateId: primitives.text(),
    username: primitives.text(),
  },
  indexes: [],
});
