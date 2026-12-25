import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { makeFinishCheckout } from './finishCheckoutV1.ts';
import { paymentLayer } from './paymentLayer.ts';
import { payment } from './paymentV1.ts';
import { makeRecordPayment } from './recordPaymentV1.ts';
import { makeReviewScheduledPayment } from './reviewScheduledPaymentV1.ts';

const checkout = { name: 'checkout' } as const;

// The pinned and stable Systems finalize independent executable contract lineages.
function makeCheckoutV1() {
  const finishCheckout = makeFinishCheckout();
  const recordPayment = makeRecordPayment();
  return makeAggregate({
    definition: checkout,
    version: 1,
    layer: paymentLayer(1),
    models: { payment },
    actors: {},
    system: { finishCheckout },
    contracts: {
      recordPayment,
      reviewScheduledPayment: makeReviewScheduledPayment(),
    },
  });
}

export const pinnedOlderRelease = makeCheckoutV1();
export const stableOlderRelease = makeCheckoutV1();
