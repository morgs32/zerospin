import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const agentReservation = defineModel({
  name: 'agentReservation',
  abbreviation: 'arv',
});
export const agentReservationV1 = makeModel({
  definition: agentReservation,
  version: 1,
  attributes: { expiresAt: primitives.integer() },
  indexes: [],
});
