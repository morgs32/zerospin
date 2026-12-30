import { defineModel, makeModel, modelRef } from '@zerospin/sdk';

// oxlint-disable-next-line eslint/no-restricted-imports -- Users and Organization have separate messages with the same ID format.
import { message } from '../../src/zerospin/models/message.ts';

import { definition } from './profileV1.ts';

export const pinnedProfileV1 = makeModel({
  definition,
  version: 1,
  attributes: {
    userId: modelRef({
      model: defineModel({ name: 'user', abbreviation: 'usr' }),
      relation: 'user',
      inverse: 'profiles',
    }),
    pinnedId: modelRef({
      model: message,
      relation: 'pinned',
      inverse: 'pins',
    }),
  },
  indexes: [],
});
