import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const replayProbeV1 = makeModel({
  definition: defineModel({ name: 'replayProbe', abbreviation: 'rpl' }),
  version: 1,
  attributes: { observation: primitives.text() },
  indexes: [],
});
