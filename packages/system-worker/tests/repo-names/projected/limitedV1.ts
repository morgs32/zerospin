import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { reservationsV1 } from '../../declarations/services/reservationsV1.ts';

import { readReservationV1 } from './readReservationV1.ts';
import { reservationV2 } from './reservationV2.ts';
import { visibleV2 } from './visibleV2.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV2 } });
export const limitedV1 = makeActor({
  definition: defineServiceActor({ name: 'limited' }),
  version: 1,
  db,
  exposedModels: { reservation: visibleV2 },
  session: {},
  authentication: reservationsV1.actors.operator.authentication,
  contracts: { readReservation: readReservationV1 },
  selections: { reservation: db.findMany(reservationV2) },
});
