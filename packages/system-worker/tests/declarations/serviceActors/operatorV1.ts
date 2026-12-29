import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 as createReservation } from '../contracts/createReservationV1.ts';
import { performReservationWorkV1 as performReservationWork } from '../contracts/performReservationWorkV1.ts';
import { reservationV1 as reservation } from '../models/reservationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const operatorV1 = makeActor({
  definition: defineServiceActor({ name: 'operator' }),
  version: 1,
  db: reservationQueries,
  exposedModels: { reservation },
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ token: Schema.Literal('operator') }),
    claimsSchema: Schema.Struct({ department: Schema.String }),
    authenticate: () =>
      Effect.succeed({
        identity: { userId: 'one' },
        claims: { department: 'billing' },
      }),
  },
  contracts: {
    performReservationWork,
    createReservation,
  },
  selections: {
    reservation: reservationQueries.findMany(reservation),
  },
});
