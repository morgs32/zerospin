import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { createReservationV2 } from './createReservationV2.ts';
import { recordReservationObservationV2 } from './recordReservationObservationV2.ts';
import { reservationsSystemActorV2 } from './reservationsSystemActorV2.ts';

export const reservationsSystemActorV3 = upgradeActor({
  from: reservationsSystemActorV2,
  version: 3,
  deprecated: { contracts: { performReservationWork: null } },
  contracts: {
    createReservation: createReservationV2,
    recordReservationObservation: recordReservationObservationV2,
  },
});
