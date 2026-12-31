import * as sdk from '@zerospin/sdk';

import { user } from './userV1.ts';

export const session = sdk.defineModel({
  name: 'session',
  abbreviation: 'ses',
});

export const sessionV1 = sdk.makeModel({
  definition: session,
  version: 1,
  attributes: {
    userId: sdk.modelRef({
      model: user,
      relation: 'user',
      inverse: 'sessions',
    }),
    tokenDigest: sdk.primitives.text({ unique: true }),
    expiresAt: sdk.primitives.date(),
  },
  indexes: [],
});
