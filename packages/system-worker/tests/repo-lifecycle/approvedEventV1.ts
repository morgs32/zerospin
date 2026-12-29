import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const approvedEventV1 = makeModel({
  definition: defineModel({ name: 'approvedEvent', abbreviation: 'evt' }),
  version: 1,
  attributes: {
    venue: primitives.enum({ values: ['online', 'room'] }),
    endsAt: primitives.integer(),
  },
  indexes: [],
});
