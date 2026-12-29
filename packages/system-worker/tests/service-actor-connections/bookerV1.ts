import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { extendReservationV1 } from './extendReservationV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const bookerV1 = makeActor({
  definition: defineServiceActor({ name: 'booker' }),
  version: 1,
  db,
  authentication: {
    identity: makeIdentity({ reservationId: primitives.text() }),
    credentialsSchema: Schema.String,
    claimsSchema: Schema.Struct({}),
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: { reservationId: credentials }, claims: {} }),
  },
  exposedModels: { reservation: reservationV1 },
  session: {},
  selections: {
    reservation: db.findMany(reservationV1, {
      where: { id: { eq: sql.placeholder('reservationId') } },
    }),
  },
  contracts: {
    createReservation: createReservationV1,
    extendReservation: extendReservationV1,
  },
});
