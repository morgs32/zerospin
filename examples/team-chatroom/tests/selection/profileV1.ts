import * as sdk from '@zerospin/sdk';

export const definition = sdk.defineModel({
  name: 'profile',
  abbreviation: 'pro',
});
export const profile = sdk.makeModel({
  definition,
  version: 1,
  indexes: [],
  attributes: {
    organizationId: sdk.primitives.text(),
    username: sdk.primitives.text(),
  },
});
