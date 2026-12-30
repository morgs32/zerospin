import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { stableOlderRelease } from './checkoutV1.ts';

export const finishCheckoutV2 = upgradeContract({
  from: stableOlderRelease.contracts.finishCheckout,
  version: 2,
  payload: { reason: primitives.text() },
  up: () => Effect.succeed({ reason: 'completed' }),
  down: () => Effect.succeed({}),
  program: ({ operations, payload }) =>
    operations.finish({
      resourceId: 'chs_finished',
      attributes: { reason: payload.reason },
    }),
});
