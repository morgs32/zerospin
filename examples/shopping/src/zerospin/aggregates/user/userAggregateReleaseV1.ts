import * as sdk from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { userActorV1 } from './actors/userActorV1';
import { checkoutExtensionV1 } from './contracts/checkoutExtensionV1';
import { cartV1 } from './models/cart/CartV1';
import { cartItemV1 } from './models/cartItem/CartItemV1';
import { cartSubmissionV1 } from './models/cartSubmission/CartSubmissionV1';
import { userAggregate } from './userAggregate';
import { userSystemActorV1 } from './userSystemActorV1';

export const userAggregateReleaseV1 = sdk.makeAggregate({
  definition: userAggregate,
  version: 1,
  models: {
    cart: cartV1,
    cartItem: cartItemV1,
    cartSubmission: cartSubmissionV1,
  },
  extensions: { checkout: checkoutExtensionV1 },
  api: {
    cartItemQuantity: {
      input: Schema.Struct({
        cartItemId: cartItemV1.table.codec.fields.id,
      }),
      execute: (db, { cartItemId }) =>
        db
          .findFirst(cartItemV1, { where: { id: { eq: cartItemId } } })
          .pipe(Effect.map(item => item?.quantity ?? null)),
    },
  },
  actors: {
    system: userSystemActorV1,
    user: userActorV1,
  },
});
