import * as sdk from '@zerospin/sdk/browser';

export const wishlistV1 = sdk.makeModel({
  definition: sdk.defineModel({ name: 'wishlist', abbreviation: 'wsh' }),
  version: 1,
  attributes: { product: sdk.primitives.text() },
  indexes: [],
});
