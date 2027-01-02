import { defineModel, makeModel, primitives } from '@zerospin/sdk';

export const membership = defineModel({
  name: 'membership',
  abbreviation: 'mem',
});

export const membershipV1 = makeModel({
  definition: membership,
  version: 1,
  attributes: { userId: primitives.text(), internalNote: primitives.text() },
  indexes: [],
});
