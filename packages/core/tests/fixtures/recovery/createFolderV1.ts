import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { folderV1 } from './folderV1.ts';

export const createFolderV1 = makeContract({
  definition: defineAggregateContract('createFolder'),
  version: 1,
  payload: {
    id: primitives.id({ abbreviation: 'fld' }),
    ownerId: primitives.text(),
  },
  operations: { create: folderV1.operations.create },
  program: ({ payload, operations }) =>
    operations.create({
      resourceId: payload.id,
      attributes: { ownerId: payload.ownerId },
    }),
});
