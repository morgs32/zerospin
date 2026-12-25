import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const membershipV1 = makeModel({
  definition: defineModel({ name: 'membership', abbreviation: 'mem' }),
  version: 1,
  attributes: {
    mailboxId: primitives.text(),
    userId: primitives.text(),
    allowed: primitives.boolean(),
  },
  indexes: [],
});
