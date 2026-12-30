import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const confirmationV1 = makeModel({
  definition: defineModel({ name: 'confirmation', abbreviation: 'cnf' }),
  version: 1,
  attributes: {
    expiresAt: primitives.integer(),
    commandId: primitives.text(),
  },
  indexes: [],
});
