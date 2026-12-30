import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const authorEntryV1 = makeModel({
  definition: defineModel({ name: 'authorEntry', abbreviation: 'aut' }),
  version: 1,
  attributes: { authorId: primitives.text() },
  indexes: [],
});
