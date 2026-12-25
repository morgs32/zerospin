import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { modelRef } from '@zerospin/core/models/modelRef';
import { primitives } from '@zerospin/shapes';

import { folder } from './folderV1.ts';

export const draftV1 = makeModel({
  definition: defineModel({ name: 'draft', abbreviation: 'dft' }),
  version: 1,
  attributes: {
    folderId: modelRef({
      model: folder,
      relation: 'folder',
      inverse: 'drafts',
    }),
    subject: primitives.text(),
  },
  indexes: [],
});
