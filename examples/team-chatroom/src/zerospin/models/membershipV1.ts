import * as sdk from '@zerospin/sdk';

export const membershipV1 = sdk.makeModel({
  definition: sdk.defineModel({ name: 'membership', abbreviation: 'mem' }),
  version: 1,
  attributes: { userId: sdk.primitives.text() },
  indexes: [],
});
