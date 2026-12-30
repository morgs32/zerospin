import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { checkoutSystemActorV2 } from './checkoutSystemActorV2.ts';
import { stableOlderRelease } from './checkoutV1.ts';
import { paymentLayer } from './paymentLayer.ts';
import { reviewScheduledPaymentV2 } from './reviewScheduledPaymentV2.ts';

export const pinnedNewerRelease = upgradeAggregate({
  version: 2,
  layer: paymentLayer(2),
  branchFrom: stableOlderRelease,
  extensions: { settleCheckout: null },
  external: { checkoutAuthorization: null },
  contracts: {
    checkoutAuthorization: null,
    reviewScheduledPayment: reviewScheduledPaymentV2,
  },
  actors: {
    system: checkoutSystemActorV2,
  },
});
