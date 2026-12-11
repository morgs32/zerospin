import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { primitives } from '@zerospin/shapes';

export const reservation = defineModel({
  name: 'reservation',
  abbreviation: 'rsv',
});

export const reservationV1 = makeModelVersion(reservation, {
  version: 1,
  attributes: { expiresAt: primitives.integer() },
  indexes: [],
});
