import * as sdk from '@zerospin/sdk';

import { user } from './userV1.ts';

export const account = sdk.defineModel({
  name: 'account',
  abbreviation: 'acc',
});

// Only credential accounts are supported. Better Auth's accountId is the user ID.
export const accountV1 = sdk.makeModel({
  definition: account,
  version: 1,
  attributes: {
    userId: sdk.modelRef({
      model: user,
      relation: 'user',
      inverse: 'accounts',
      unique: true,
    }),
    sealedPassword: sdk.primitives.text(),
  },
  indexes: [],
});
