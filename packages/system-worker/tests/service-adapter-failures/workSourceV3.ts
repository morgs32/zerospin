import { upgradeService } from '@zerospin/core/service/make/makeService';

import { registerReservationWorkV3 } from './performReservationWorkV3.ts';
import { workSourceV2 } from './workSourceV2.ts';

export const workSourceV3 = upgradeService({
  rebuildFrom: workSourceV2,
  version: 3,
  contracts: { performReservationWork: registerReservationWorkV3() },
});
