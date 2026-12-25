import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { modelRef } from '@zerospin/core/models/modelRef';
import { primitives } from '@zerospin/shapes';

import { folder } from './folderV1.ts';

export const file = defineModel({ name: 'file', abbreviation: 'fil' });
export const fileV1 = makeModel({
  definition: file,
  version: 1,
  attributes: {
    folderId: modelRef({ model: folder, relation: 'folder', inverse: 'files' }),
    name: primitives.text(),
    senderUserId: primitives.text(),
  },
  indexes: [{ name: 'file_path', columns: ['folderId', 'name'], unique: true }],
});
