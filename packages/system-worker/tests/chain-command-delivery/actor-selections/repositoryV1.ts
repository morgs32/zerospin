import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { modelRef } from '@zerospin/core/models/modelRef';
import { primitives } from '@zerospin/shapes';

import { organization } from './organizationV1.ts';

export const repositoryV1 = makeModel({
  definition: defineModel({ name: 'repository', abbreviation: 'rep' }),
  version: 1,
  attributes: {
    ownerId: modelRef({
      model: organization,
      relation: 'owner',
      inverse: 'repositories',
      nullable: false,
    }),
    name: primitives.text(),
  },
  indexes: [],
});
