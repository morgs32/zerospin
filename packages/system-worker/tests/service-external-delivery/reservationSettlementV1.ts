import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const reservationSettlementV1 = makeModel({
  definition: defineModel({
    name: 'reservationSettlement',
    abbreviation: 'rst',
  }),
  version: 1,
  attributes: {
    commandId: primitives.text(),
    value: primitives.text(),
  },
  indexes: [],
});
