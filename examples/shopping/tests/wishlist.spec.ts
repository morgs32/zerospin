import { expect, it } from '@effect/vitest';
import { makeAggregateSpec } from '@zerospin/core/declaration/makeReleaseSpecs';
import * as sdk from '@zerospin/sdk';
import { upgradeActor, upgradeAggregate } from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import { assert, type Equals } from 'tsafe';
import { expectTypeOf } from 'vitest';

import { userActorV1 } from '../src/zerospin/aggregates/user/actors/userActorV1.ts';
import { userAggregateReleaseV3 } from '../src/zerospin/aggregates/user/userAggregateReleaseV3.ts';

import { addToWishlistV1 } from './addToWishlistV1.ts';
import { wishlistV1 } from './wishlistV1.ts';

it('patches Wishlist without changing the previous descriptor', () => {
  const wishlistV2 = sdk.upgradeModel({
    from: wishlistV1,
    version: 2,
    attributes: { note: sdk.primitives.text() },
  });
  expect(Object.keys(wishlistV1.attributes)).toEqual(['product']);
  expect(Object.keys(wishlistV2.attributes)).toEqual(['product', 'note']);
});

it('keeps Wishlist executable after grant withdrawal until the release ends support', () => {
  const userWithWishlist = upgradeActor({
    from: userActorV1,
    exposedModels: { wishlist: wishlistV1 },
    contracts: { addToWishlist: addToWishlistV1 },
    guards: {
      addToWishlist: ({ payload }) =>
        Effect.sync(() => {
          payload.product.trim();
        }),
    },
  });

  expectTypeOf(userWithWishlist.contracts.addToWishlist).toEqualTypeOf(
    addToWishlistV1,
  );
  expectTypeOf(userWithWishlist.contracts.checkout).toEqualTypeOf(
    userActorV1.contracts.checkout,
  );
  expectTypeOf(userActorV1.contracts).not.toHaveProperty('addToWishlist');
  expect(userWithWishlist.version).toBe(2);
  expect(userWithWishlist.contracts.checkout).toBe(
    userActorV1.contracts.checkout,
  );
  expect(userActorV1.contracts).not.toHaveProperty('addToWishlist');

  const userV4 = upgradeAggregate({
    rebuildFrom: userAggregateReleaseV3,
    version: 4,
    models: { wishlist: wishlistV1 },
    actors: {
      user: {
        actor: userWithWishlist,
        selections: db => {
          assert<Equals<typeof db.models.wishlist, typeof wishlistV1>>();
          return { wishlist: db.findMany(wishlistV1) };
        },
      },
    },
  });
  expect(userV4.models.wishlist).toBe(wishlistV1);
  expect(userV4.actors.user.capturedSelections.wishlist.model).toBe(wishlistV1);
  expect(userV4.actors.user.capturedSelections.cart).toBe(
    userActorV1.capturedSelections.cart,
  );
  expect(userAggregateReleaseV3.models).not.toHaveProperty('wishlist');
  const changed = sdk.upgradeContract({
    from: addToWishlistV1,
    version: 2,
    payload: { product: null, item: sdk.primitives.text() },
    up: ({ payload }) => Effect.succeed({ item: payload.product }),
    down: ({ payload }) => Effect.succeed({ product: payload.item }),
    program: ({ payload, operations }) =>
      operations.add({
        resourceId: sdk.prefixId(wishlistV1, payload.item),
        attributes: { product: payload.item },
      }),
  });
  expect(changed.previous).toBe(addToWishlistV1);
  expect(addToWishlistV1.next).toBe(changed);
  expect(() =>
    upgradeActor({
      from: userV4.actors.user,
      contracts: { addToWishlist: changed },
    }),
  ).toThrow(
    'Inherited guard user.addToWishlist requires its original payload field product',
  );

  const reader = upgradeActor({
    from: userV4.actors.user,
    contracts: { addToWishlist: null },
    exposedModels: { wishlist: null },
  });
  const userV5 = upgradeAggregate({
    branchFrom: userV4,
    version: 5,
    actors: { user: reader },
  });
  expectTypeOf(userV5.actors.user.version).toEqualTypeOf<3>();
  expectTypeOf(userV5.actors.user.contracts).not.toHaveProperty(
    'addToWishlist',
  );
  expect(userV5.actors.user.contracts).not.toHaveProperty('addToWishlist');
  expect(userV4.actors.user.contracts.addToWishlist).toBe(addToWishlistV1);
  expect(userV5.actors.user.exposedModels).not.toHaveProperty('wishlist');
  expect(userV5.actors.user.capturedSelections.wishlist).toBe(
    userV4.actors.user.capturedSelections.wishlist,
  );
  const spec = makeAggregateSpec(userV5);
  expect(spec.contracts.addToWishlist).toBe(addToWishlistV1.version);
  expect(spec.trustedContracts).not.toHaveProperty('addToWishlist');
  expect(spec.deprecatedContracts ?? []).not.toContain('addToWishlist');
  expect(userV5.models.wishlist).toBe(wishlistV1);

  const userV6 = upgradeAggregate({
    rebuildFrom: userV5,
    version: 6,
    endSupport: ['addToWishlist'],
  });
  expect(makeAggregateSpec(userV6).contracts).not.toHaveProperty(
    'addToWishlist',
  );
  expect(makeAggregateSpec(userV5).contracts.addToWishlist).toBe(
    addToWishlistV1.version,
  );
});

it('changes one guard without dropping the other guards on the same Actor', () => {
  const checkout = () => Effect.void;
  const addToCart = () => Effect.void;
  const guarded = upgradeActor({
    from: userActorV1,
    guards: { checkout, addToCart },
  });
  const revised = upgradeActor({ from: guarded, guards: { checkout: null } });
  expect(revised.guards).toEqual({ addToCart });
  expect(guarded.guards).toEqual({ checkout, addToCart });
});
