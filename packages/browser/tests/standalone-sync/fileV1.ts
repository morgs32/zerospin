import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import { primitives } from '@zerospin/shapes';

import { folder } from './folderV1.ts';

export const file = defineModel({ name: 'file', abbreviation: 'fil' });
export const fileV1 = makeModelVersion(file, {
  version: 1,
  attributes: {
    folderId: modelRef({ model: folder, relation: 'folder', inverse: 'files' }),
    name: primitives.text(),
  },
  indexes: [{ name: 'file_path', columns: ['folderId', 'name'], unique: true }],
});
