import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { failingProbeV2 } from './failingProbeV2.ts';
import { recordFailedProbeV2 } from './recordFailedProbeV2.ts';
import { reservationsSystemActorV2 } from './reservationsSystemActorV2.ts';

export const reservationsSystemActorV3 = upgradeActor({
  from: reservationsSystemActorV2,
  version: 3,
  deprecated: { contracts: { requestReservationUsername: null } },
  contracts: {
    recordFailedProbe: recordFailedProbeV2,
    failingProbe: failingProbeV2,
  },
});
