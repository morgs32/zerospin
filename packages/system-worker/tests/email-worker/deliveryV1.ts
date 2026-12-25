import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const deliveryV1 = makeModel({
  definition: defineModel({ name: 'delivery', abbreviation: 'dlv' }),
  version: 1,
  attributes: { workerId: primitives.text() },
  indexes: [],
});
