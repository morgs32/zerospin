import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

export const reservationsSystemActorV2 = upgradeActor({
  from: reservationsV1.actors.system,
  version: 2,
  deprecated: {
    contracts: {
      performReservationWork:
        reservationsV1.actors.system.contracts.performReservationWork,
    },
  },
});
