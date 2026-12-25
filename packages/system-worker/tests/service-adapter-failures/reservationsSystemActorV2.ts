import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { createReservationV2 } from './createReservationV2.ts';
import { recordReservationObservationV2 } from './recordReservationObservationV2.ts';

export const reservationsSystemActorV2 = upgradeActor({
  from: reservationsV1.actors.system,
  version: 2,
  contracts: {
    createReservation: createReservationV2,
    recordReservationObservation: recordReservationObservationV2,
    performReservationWork: null,
  },
});
