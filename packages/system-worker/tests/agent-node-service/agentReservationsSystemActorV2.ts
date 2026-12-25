import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';

const reservationQueries = makeQueryDbVersion({
  models: {
    agentReservation: agentReservationsV1.models.agentReservation,
    reservation: reservationV1,
  },
});
export const agentReservationsSystemActorV2 = upgradeActor({
  from: agentReservationsV1.actors.system,
  version: 2,
  db: reservationQueries,
  selections: { reservation: reservationQueries.findMany(reservationV1) },
  contracts: {
    performReservationWork: performReservationWorkV1,
  },
});
