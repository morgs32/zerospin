import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { createReservationV2 } from './createReservationV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsSystemActorV2 = upgradeActor({
  from: reservationsV1.actors.system,
  version: 2,
  contracts: { createReservation: createReservationV2 },
});
