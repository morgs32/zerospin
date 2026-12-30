import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { reservationsV1 } from '../../declarations/services/reservationsV1.ts';

import { recordReservationV1 } from './recordReservationV1.ts';
import { reservationObservationV1 } from './reservationObservationV1.ts';
import { reservationV2 } from './reservationV2.ts';
import { visibleV2 } from './visibleV2.ts';

const db = makeQueryDbVersion({
  models: {
    reservation: reservationV2,
    reservationObservation: reservationObservationV1,
  },
});
export const limitedV1 = makeActor({
  definition: defineServiceActor({ name: 'limited' }),
  version: 1,
  db,
  exposedModels: {
    reservation: visibleV2,
    reservationObservation: reservationObservationV1,
  },
  session: {},
  authentication: reservationsV1.actors.operator.authentication,
  contracts: { recordReservation: recordReservationV1 },
  selections: {
    reservation: db.findMany(reservationV2),
    reservationObservation: db.findMany(reservationObservationV1),
  },
});
