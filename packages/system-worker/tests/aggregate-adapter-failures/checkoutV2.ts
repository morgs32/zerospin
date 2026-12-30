import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { checkoutRecorderV2 } from './checkoutRecorderV2.ts';
import { stableOlderRelease } from './checkoutV1.ts';
import { finishCheckoutV2 } from './finishCheckoutV2.ts';
import { paymentLayer } from './paymentLayer.ts';
import { requestPayment } from './requestPaymentV1.ts';
import { reviewScheduledPaymentV2 } from './reviewScheduledPaymentV2.ts';
import { settleCheckoutV2 } from './settleCheckoutV2.ts';

export const checkoutV2Changes = {
  version: 2,
  layer: paymentLayer(2),
  actors: { recorder: checkoutRecorderV2 },
  extensions: { settleCheckout: null },
  external: { checkoutAuthorization: null },
  contracts: {
    requestPayment,
    finishCheckout: finishCheckoutV2,
    settleCheckout: settleCheckoutV2,
  },
  scheduled: {
    reviewScheduledPayment: reviewScheduledPaymentV2,
  },
} as const;

export const pinnedNewerRelease = upgradeAggregate({
  ...checkoutV2Changes,
  branchFrom: stableOlderRelease,
});
