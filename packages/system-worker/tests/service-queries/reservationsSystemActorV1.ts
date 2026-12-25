import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { reservationNoteV1 } from './reservationNoteV1.ts';

const db = makeQueryDbVersion({
  models: {
    reservation: reservationV1,
    reservationNote: reservationNoteV1,
    agentReservation: agentReservationV1,
  },
});
export const reservationsSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    reservation: db.findMany(db.models.reservation),
    reservationNote: db.findMany(db.models.reservationNote),
    agentReservation: db.findMany(db.models.agentReservation),
  },
  contracts: { createReservation: createReservationV1 },
});
