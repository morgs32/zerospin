import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { primitives } from '@zerospin/shapes';

export const reservationSlotV1 = makeModelVersion(
  defineModel({ name: 'reservationSlot', abbreviation: 'slt' }),
  {
    version: 1,
    attributes: { expiresAt: primitives.integer({ unique: true }) },
    indexes: [],
  },
);
