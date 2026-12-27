import * as sdk from '@zerospin/sdk';

export const teamAdminV1 = sdk.makeModel({
  definition: sdk.defineModel({ name: 'teamAdmin', abbreviation: 'tad' }),
  version: 1,
  attributes: { userId: sdk.primitives.text() },
  indexes: [],
});
