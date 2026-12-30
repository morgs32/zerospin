import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const codecObservationV1 = makeModel({
  definition: defineModel({ name: 'codecObservation', abbreviation: 'cod' }),
  version: 1,
  attributes: { content: primitives.text() },
  indexes: [],
});
