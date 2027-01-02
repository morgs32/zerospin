import { makeModel, primitives } from '@zerospin/sdk';

import {
  directoryFields,
  membershipDefinition,
} from './membershipDefinition.ts';

export const membership = makeModel({
  definition: membershipDefinition,
  version: 1,
  attributes: { ...directoryFields, internalNote: primitives.text() },
  indexes: [],
});
