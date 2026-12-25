import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { draftV1 } from './draftV1.ts';

export const createDraftV1 = makeContract({
  definition: defineAggregateContract('createDraft'),
  version: 1,
  payload: { folderId: primitives.id({ abbreviation: 'fld' }) },
  operations: { create: draftV1.operations.create },
  program: ({ payload, operations }) =>
    operations.create({
      resourceId: 'dft_one',
      attributes: { folderId: payload.folderId, subject: '' },
    }),
});
