import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { checkoutAuthorizationV1 } from './checkoutAuthorizationV1.ts';
import { makeCheckoutRecorder } from './checkoutRecorderV1.ts';
import { checkoutStatusV1 } from './checkoutStatusV1.ts';
import { makeFinishCheckout } from './finishCheckoutV1.ts';
import { paymentLayer } from './paymentLayer.ts';
import { paymentRequestV1 } from './paymentRequestV1.ts';
import { payment } from './paymentV1.ts';
import { makeReviewScheduledPayment } from './reviewScheduledPaymentV1.ts';
import { makeSettleCheckoutExtension } from './settleCheckoutExtensionV1.ts';
import { makeSettleCheckout } from './settleCheckoutV1.ts';

const checkout = defineAggregate({ name: 'checkout' });

// The pinned and stable Systems finalize independent executable contract lineages.
function makeCheckoutV1() {
  const settleCheckout = makeSettleCheckout();
  return makeAggregate({
    definition: checkout,
    version: 1,
    layer: paymentLayer(1),
    models: { payment, checkoutStatus: checkoutStatusV1 },
    actors: { recorder: makeCheckoutRecorder() },

    external: {
      checkoutAuthorization: checkoutAuthorizationV1,
      paymentRequest: paymentRequestV1,
    },
    extensions: { settleCheckout: makeSettleCheckoutExtension(settleCheckout) },
    contracts: {
      finishCheckout: makeFinishCheckout(),
      settleCheckout,
      reviewScheduledPayment: makeReviewScheduledPayment(),
    },
  });
}

export const pinnedOlderRelease = makeCheckoutV1();
export const stableOlderRelease = makeCheckoutV1();
