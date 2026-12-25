import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { performReservationWorkV1 } from '../contracts/performReservationWorkV1.ts';
import { reservationV1 } from '../models/reservationV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const reservationWorkSystemActorV1 = makeActor({
  definition: defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    reservation: db.findMany(db.models.reservation),
  },
  contracts: { performReservationWork: performReservationWorkV1 },
});
