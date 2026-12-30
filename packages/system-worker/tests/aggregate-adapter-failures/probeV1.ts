import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const probe = makeModel({
  definition: defineModel({ name: 'probe', abbreviation: 'prb' }),
  version: 1,
  attributes: { observation: primitives.text() },
  indexes: [],
});
