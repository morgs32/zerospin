import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const checkoutStatusV1 = makeModel({
  definition: defineModel({ name: 'checkoutStatus', abbreviation: 'chs' }),
  version: 1,
  attributes: { reason: primitives.text() },
  indexes: [],
});
