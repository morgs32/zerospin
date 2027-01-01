import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';

import { stableOlderRelease } from './checkoutV1.ts';

export const finishCheckoutV2 = upgradeContract({
  from: stableOlderRelease.contracts.finishCheckout,
  version: 2,
  payload: { reason: primitives.text() },
  up: () => ({ reason: 'completed' }),
  down: () => ({}),
  program: ({ operations, payload }) =>
    operations.finish({
      resourceId: 'chs_finished',
      attributes: { reason: payload.reason },
    }),
});
