import * as sdk from '@zerospin/sdk';

import { wishlistV1 } from './wishlistV1.ts';

export const addToWishlistV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('addToWishlist'),
  version: 1,
  payload: { product: sdk.primitives.text() },
  operations: { add: wishlistV1.operations.create },
  program: ({ payload, operations }) =>
    operations.add({
      resourceId: sdk.prefixId(wishlistV1, payload.product),
      attributes: { product: payload.product },
    }),
});
