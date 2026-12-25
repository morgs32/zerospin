import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 as createReservation } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 as performReservationWork } from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const operatorV1 = makeActor({
  definition: defineServiceActor({ name: 'operator' }),
  version: 1,
  db: reservationQueries,
  session: { exposedModels: { reservation } },
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ passcode: Schema.NumberFromString }),
    claimsSchema: Schema.Struct({ department: Schema.String }),
    authenticate: ({ credentials }) =>
      credentials.passcode === 2468 || credentials.passcode === 2469
        ? Effect.succeed({
            identity: {
              userId:
                credentials.passcode === 2469 ? 'refused' : 'service reader',
            },
            claims: { department: 'finance' },
          })
        : Effect.fail(makeZerospinError('fixture-passcode-invalid')),
  },
  contracts: {
    performReservationWork,
    createReservation,
  },
  authorize: ({ identity }) =>
    identity.userId === 'refused'
      ? Effect.fail(makeZerospinError('fixture-service-authorization-refused'))
      : Effect.void,
  selections: {
    reservation: reservationQueries.findMany(reservation),
  },
});
