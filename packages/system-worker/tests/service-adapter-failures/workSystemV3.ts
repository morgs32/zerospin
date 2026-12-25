import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { registerReservationWorkV3 } from './performReservationWorkV3.ts';
import { workSystemV2 } from './workSystemV2.ts';

export const workSystemV3 = upgradeActor({
  from: workSystemV2,
  contracts: { performReservationWork: registerReservationWorkV3() },
});
