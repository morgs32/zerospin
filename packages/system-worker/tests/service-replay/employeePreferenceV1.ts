import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const employeePreferenceV1 = makeModel({
  definition: defineModel({ name: 'employeePreference', abbreviation: 'prf' }),
  version: 1,
  attributes: {
    book: primitives.boolean(),
    showReservations: primitives.boolean(),
    showName: primitives.boolean(),
  },
  indexes: [],
});
