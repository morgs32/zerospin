import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { stableOlderRelease } from './checkoutV1.ts';
import { finishCheckoutV2 } from './finishCheckoutV2.ts';
import { paymentLayer } from './paymentLayer.ts';
import { paymentRequestV1 } from './paymentRequestV1.ts';
import { recordPaymentV2 } from './recordPaymentV2.ts';
import { requestPayment } from './requestPaymentV1.ts';
import { reviewPayment } from './reviewPaymentV1.ts';
import { reviewScheduledPaymentV2 } from './reviewScheduledPaymentV2.ts';

export const pinnedNewerRelease = upgradeAggregate({
  version: 2,
  layer: paymentLayer(2),
  branchFrom: stableOlderRelease,
  system: { requestPayment, finishCheckout: finishCheckoutV2 },
  contracts: {
    recordPayment: recordPaymentV2,
    reviewPayment,
    reviewScheduledPayment: reviewScheduledPaymentV2,
  },
  external: { paymentRequest: paymentRequestV1 },
});
