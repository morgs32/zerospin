import { makeLimitedModel } from '@zerospin/sdk';

import {
  directoryFields,
  membershipDefinition,
} from './membershipDefinition.ts';

export const directoryMembership = makeLimitedModel({
  definition: membershipDefinition,
  version: 1,
  attributes: directoryFields,
  indexes: [],
});
