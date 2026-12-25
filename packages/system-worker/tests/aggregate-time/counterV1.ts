import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const counter = makeModel({
  definition: defineModel({ name: 'counter', abbreviation: 'ctr' }),
  version: 1,
  attributes: { value: primitives.integer() },
  indexes: [],
});
