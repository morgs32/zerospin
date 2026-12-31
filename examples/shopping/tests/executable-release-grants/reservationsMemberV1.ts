import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { createReservationV1 } from '../../../../packages/system-worker/tests/declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { authentication } from './authentication.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });

export const reservationsMemberV1 = makeActor({
  definition: defineServiceActor({ name: 'member' }),
  version: 1,
  db,
  selections: { reservation: db.findMany(reservationV1) },
  authentication,
  contracts: { createReservation: createReservationV1 },
});
