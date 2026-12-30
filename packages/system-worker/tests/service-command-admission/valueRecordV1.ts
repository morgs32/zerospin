import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const valueRecordV1 = makeModel({
  definition: defineModel({ name: 'valueRecord', abbreviation: 'val' }),
  version: 1,
  attributes: { value: primitives.text() },
  indexes: [],
});
