import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { dispatchReservationProbeV1 } from './dispatchReservationProbeV1.ts';
import { requestReservationUsernameV1 } from './requestReservationUsernameV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const reservationsSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    reservation: db.findMany(db.models.reservation),
  },
  contracts: {
    createReservation: createReservationV1,
    dispatchReservationProbe: dispatchReservationProbeV1,
    performReservationWork: performReservationWorkV1,
    requestReservationUsername: requestReservationUsernameV1,
  },
});
