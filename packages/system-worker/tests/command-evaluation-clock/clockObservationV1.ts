import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const clockObservationV1 = makeModel({
  definition: defineModel({ name: 'clockObservation', abbreviation: 'obs' }),
  version: 1,
  attributes: { time: primitives.integer() },
  indexes: [],
});
