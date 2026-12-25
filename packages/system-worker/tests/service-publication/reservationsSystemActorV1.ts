import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { createReservationV1 } from './createReservationV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const reservationsSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    reservation: db.findMany(db.models.reservation),
  },
  contracts: { createReservation: createReservationV1 },
});
