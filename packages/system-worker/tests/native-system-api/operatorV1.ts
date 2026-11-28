import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 as createReservation } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 as performReservationWork } from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const operatorV1 = makeServiceActorRelease(
  { name: 'operator' },
  {
    version: 1,
    db: reservationQueries,
    exposedModels: { reservation },
    authentication: {
      credentialsSchema: Schema.Struct({ passcode: Schema.NumberFromString }),
      claimsSchema: Schema.Struct({ department: Schema.String }),
      authenticate: ({ credentials }) =>
        credentials.passcode === 2468
          ? Effect.succeed({ userId: 'service reader', department: 'finance' })
          : Effect.fail(makeZerospinError('fixture-passcode-invalid')),
    },
    contracts: {
      performReservationWork,
      createReservation,
    },
    authorize: ({ sessionName }) =>
      sessionName === 'refused'
        ? Effect.fail(
            makeZerospinError('fixture-service-authorization-refused'),
          )
        : Effect.void,
    selections: {
      reservation: reservationQueries.query.reservation.findMany({}),
    },
  },
);
