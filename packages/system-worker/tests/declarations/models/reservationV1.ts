import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const reservation = defineModel({
  name: 'reservation',
  abbreviation: 'rsv',
});

export const reservationV1 = makeModel({
  definition: reservation,
  version: 1,
  attributes: { expiresAt: primitives.integer() },
  indexes: [],
});
