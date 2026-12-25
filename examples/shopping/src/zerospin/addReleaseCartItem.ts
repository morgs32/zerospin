import type * as sdk from '@zerospin/sdk/server';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';

import { system } from './system';
import { latestUserRelease } from './userReleaseSelection';

export const seeds: sdk.ISeedProgram = api =>
  Effect.gen(function* () {
    const release = system.aggregates.user.releases[latestUserRelease];
    if (!release) throw new Error(`Missing Shopping user@${latestUserRelease}`);
    const aggregateId = 'user_release_demo';
    const user = api.getAggregateApi(release, aggregateId);
    const cartItemId = 'cit_release';
    const outcome = yield* user.actors.system().addReleaseCartItem({
      cartId: 'crt_release',
      cartItemId,
      product: { id: 'prd_release', name: 'Coffee Mug', price: 1400 },
    });
    if (outcome.result._tag === 'Failure') {
      return yield* Effect.fail(outcome.result.failure);
    }
    const item = yield* user.queries.cartItemQuantity({ cartItemId });
    if (item._tag === 'Failure') return yield* Effect.fail(item.failure);
    yield* Console.log({
      aggregateVersion: latestUserRelease,
      quantity: item.success,
    });
  });
