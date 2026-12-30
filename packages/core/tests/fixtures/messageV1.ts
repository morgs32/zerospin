import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const messageV1 = makeModel({
  definition: defineModel({ name: 'message', abbreviation: 'msg' }),
  version: 1,
  attributes: { author: primitives.text(), body: primitives.text() },
  indexes: [],
});
