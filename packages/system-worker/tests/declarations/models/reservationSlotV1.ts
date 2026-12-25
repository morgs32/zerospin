import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const reservationSlotV1 = makeModel({
  definition: defineModel({ name: 'reservationSlot', abbreviation: 'slt' }),
  version: 1,
  attributes: { expiresAt: primitives.integer({ unique: true }) },
  indexes: [],
});
