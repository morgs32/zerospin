import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { reservationsV1 } from './reservationsV1.ts';

export const reservationsSystemActorV2 = upgradeActor({
  from: reservationsV1.actors.system,
  version: 2,
  deprecated: {
    contracts: {
      requestReservationUsername:
        reservationsV1.actors.system.contracts.requestReservationUsername,
    },
  },
});
