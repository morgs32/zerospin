import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { primitives } from '@zerospin/shapes';

export const userV1 = makeModelVersion(
  defineModel({ name: 'user', abbreviation: 'usr' }),
  {
    version: 1,
    attributes: {
      aggregateId: primitives.text(),
      username: primitives.text(),
    },
    indexes: [],
  },
);
