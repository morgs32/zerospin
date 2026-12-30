import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const reservationCountV1 = makeModel({
  definition: defineModel({ name: 'reservationCount', abbreviation: 'cnt' }),
  version: 1,
  attributes: { count: primitives.integer() },
  indexes: [],
});
