import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const actorNoteV1 = makeModel({
  definition: defineModel({ name: 'actorNote', abbreviation: 'ant' }),
  version: 1,
  attributes: { note: primitives.text() },
  indexes: [],
});
