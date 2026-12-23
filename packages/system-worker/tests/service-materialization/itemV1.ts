import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import { primitives } from '@zerospin/shapes';

const item = defineModel({ name: 'item', abbreviation: 'itm' });

export const itemV1 = makeModelVersion(item, {
  version: 1,
  attributes: {
    label: primitives.text({ unique: true }),
    parentId: modelRef({
      model: item,
      relation: 'parent',
      inverse: 'children',
      nullable: true,
    }),
  },
  indexes: [],
});
