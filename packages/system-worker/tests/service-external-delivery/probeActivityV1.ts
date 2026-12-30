import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const probeActivityV1 = makeModel({
  definition: defineModel({ name: 'probeActivity', abbreviation: 'pat' }),
  version: 1,
  attributes: { state: primitives.text() },
  indexes: [],
});
