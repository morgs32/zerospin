import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

export function registerReservationWorkV3() {
  upgradeServiceContractRelease(performReservationWorkV2, { version: 3 });
}
