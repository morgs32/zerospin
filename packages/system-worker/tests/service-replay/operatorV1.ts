import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 as sharedOperatorV1 } from '../declarations/serviceActors/operatorV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const operatorV1 = makeActor({
  definition: defineServiceActor({ name: 'operator' }),
  version: 1,
  db,
  authentication: sharedOperatorV1.authentication,
  exposedModels: { reservation: reservationV1 },
  session: {},
  selections: { reservation: db.findMany(reservationV1) },
  contracts: { performReservationWork: performReservationWorkV1 },
});
