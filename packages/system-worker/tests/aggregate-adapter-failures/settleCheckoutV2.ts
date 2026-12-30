import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { prefixId } from '@zerospin/core/models/prefixId';
import * as Effect from 'effect/Effect';

import { stableOlderRelease } from './checkoutV1.ts';
import { checkoutStatusV1 } from './checkoutStatusV1.ts';

export const settleCheckoutV2 = upgradeContract({
  from: stableOlderRelease.contracts.settleCheckout,
  version: 2,
  models: { checkoutStatus: { model: checkoutStatusV1, fields: ['reason'] } },
  operations: { settle: checkoutStatusV1.operations.create },
  program: Effect.fn(function* ({ db, operations, payload }) {
    const resourceId = prefixId(checkoutStatusV1, payload.paymentId);
    const settled = yield* db.findFirst(checkoutStatusV1, {
      where: { id: resourceId },
    });
    if (settled) return;
    yield* operations.settle({
      resourceId,
      attributes: { reason: 'settled' },
    });
  }),
});
