import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { failingProbeV2 } from './failingProbeV2.ts';
import { recordFailedProbeV2 } from './recordFailedProbeV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsSystemActorV2 = upgradeActor({
  from: reservationsV1.actors.system,
  version: 2,
  contracts: {
    requestReservationUsername: null,
    recordFailedProbe: recordFailedProbeV2,
    failingProbe: failingProbeV2,
  },
});
