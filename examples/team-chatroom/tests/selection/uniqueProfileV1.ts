import * as sdk from '@zerospin/sdk';

export const uniqueProfileV1 = sdk.makeLimitedModel({
  definition: { name: 'profile', abbreviation: 'pro' },
  version: 1,
  attributes: { username: sdk.primitives.text({ unique: true }) },
  indexes: [],
});
