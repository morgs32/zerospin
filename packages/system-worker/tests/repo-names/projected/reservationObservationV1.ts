import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const reservationObservationV1 = makeModel({
  definition: defineModel({
    name: 'reservationObservation',
    abbreviation: 'rso',
  }),
  version: 1,
  attributes: {
    reservationId: primitives.text(),
    expiresAt: primitives.integer(),
  },
  indexes: [],
});
