import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const inboxMessageV1 = makeModel({
  definition: defineModel({ name: 'inboxMessage', abbreviation: 'imb' }),
  version: 1,
  attributes: { body: primitives.text() },
  indexes: [],
});
