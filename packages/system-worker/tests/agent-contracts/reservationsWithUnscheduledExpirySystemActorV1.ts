import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { changeServiceReservationV1 } from '../declarations/contracts/service/changeServiceReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

const db = makeQueryDbVersion({
  models: {
    agentReservation: agentReservationV1,
    reservation: reservationV1,
  },
});
export const reservationsWithUnscheduledExpirySystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    agentReservation: db.findMany(db.models.agentReservation),
    reservation: db.findMany(db.models.reservation),
  },
  contracts: { changeServiceReservation: changeServiceReservationV1 },
});
