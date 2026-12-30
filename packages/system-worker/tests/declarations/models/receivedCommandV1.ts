import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const receivedCommandV1 = makeModel({
  definition: defineModel({ name: 'receivedCommand', abbreviation: 'rcv' }),
  version: 1,
  attributes: { commandId: primitives.text() },
  indexes: [],
});
