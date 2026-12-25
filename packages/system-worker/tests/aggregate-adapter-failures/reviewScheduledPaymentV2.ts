import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';

import { stableOlderRelease } from './checkoutV1.ts';

export const reviewScheduledPaymentV2 = upgradeContract({
  from: stableOlderRelease.contracts.reviewScheduledPayment,
  version: 2,
});
