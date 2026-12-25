import * as sdk from '@zerospin/sdk/browser';

import { wishlistV1 } from './wishlistV1.ts';

export const addToWishlistV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('addToWishlist'),
  version: 1,
  payload: { product: sdk.primitives.text() },
  models: { wishlist: { model: wishlistV1, fields: ['product'] } },
});
