import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const folder = defineModel({ name: 'folder', abbreviation: 'fld' });
export const folderV1 = makeModel({
  definition: folder,
  version: 1,
  attributes: { ownerId: primitives.text() },
  indexes: [],
});
