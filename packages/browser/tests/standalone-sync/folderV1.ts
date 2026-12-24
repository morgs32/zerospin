import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';

export const folder = defineModel({ name: 'folder', abbreviation: 'fld' });
export const folderV1 = makeModelVersion(folder, {
  version: 1,
  attributes: {},
  indexes: [],
});
