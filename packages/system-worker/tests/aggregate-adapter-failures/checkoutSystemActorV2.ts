import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { stableOlderRelease } from './checkoutV1.ts';
import { finishCheckoutV2 } from './finishCheckoutV2.ts';
import { requestPayment } from './requestPaymentV1.ts';

export const checkoutSystemActorV2 = upgradeActor({
  from: stableOlderRelease.actors.system,
  version: 2,
  contracts: { requestPayment, finishCheckout: finishCheckoutV2 },
});
