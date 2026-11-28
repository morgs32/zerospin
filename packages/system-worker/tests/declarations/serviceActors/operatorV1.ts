import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 as createReservation } from '../contracts/createReservationV1.ts';
import { performReservationWorkV1 as performReservationWork } from '../contracts/performReservationWorkV1.ts';
import { reservationV1 as reservation } from '../models/reservationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const operatorV1 = makeServiceActorRelease(
  { name: 'operator' },
  {
    version: 1,
    db: reservationQueries,
    exposedModels: { reservation },
    authentication: {
      credentialsSchema: Schema.Struct({ token: Schema.Literal('operator') }),
      claimsSchema: Schema.Struct({ department: Schema.String }),
      authenticate: () =>
        Effect.succeed({ userId: 'one', department: 'billing' }),
    },
    contracts: {
      performReservationWork,
      createReservation,
    },
    selections: {
      reservation: reservationQueries.query.reservation.findMany({}),
    },
  },
);
