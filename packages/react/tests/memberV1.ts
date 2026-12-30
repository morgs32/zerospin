import { defineModel, makeModel, primitives } from '@zerospin/sdk';

export const memberV1 = makeModel({
  definition: defineModel({ name: 'member', abbreviation: 'mem' }),
  version: 1,
  attributes: {
    userId: primitives.text(),
    role: primitives.text({ nullable: true }),
  },
  indexes: [],
});
