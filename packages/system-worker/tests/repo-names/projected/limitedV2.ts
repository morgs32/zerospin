import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { reservationV1 } from '../../declarations/models/reservationV1.ts';

import { limitedV1 } from './limitedV1.ts';
import { reservationObservationV1 } from './reservationObservationV1.ts';

const db = makeQueryDbVersion({
  models: {
    reservation: reservationV1,
    reservationObservation: reservationObservationV1,
  },
});
export const limitedV2 = upgradeActor({
  from: limitedV1,
  db,
  selections: {
    reservation: db.findMany(reservationV1),
    reservationObservation: db.findMany(reservationObservationV1),
  },
  exposedModels: null,
  contracts: { recordReservation: null },
});
