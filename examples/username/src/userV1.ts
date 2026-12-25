import * as sdk from '@zerospin/sdk';

import { userModel } from './userModel';

export const userV1 = sdk.makeModel({
  definition: userModel,
  version: 1,
  attributes: { username: sdk.primitives.text({ nullable: true }) },
  indexes: [],
});
