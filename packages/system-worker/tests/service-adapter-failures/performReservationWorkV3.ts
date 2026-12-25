import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

export function registerReservationWorkV3() {
  upgradeContract({ from: performReservationWorkV2, version: 3 });
}
