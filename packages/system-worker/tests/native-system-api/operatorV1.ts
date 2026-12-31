import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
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

import { organizationV1 } from './organizationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const operatorV1 = makeActor({
  definition: defineServiceActor({ name: 'operator' }),
  version: 1,
  db: reservationQueries,
  exposedModels: { reservation },
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ passcode: Schema.NumberFromString }),
    claimsSchema: Schema.Struct({ department: Schema.String }),
    authenticate: ({ credentials }) =>
      [2468, 2469, 2470].includes(credentials.passcode)
        ? Effect.succeed({
            identity: {
              userId:
                credentials.passcode === 2469
                  ? 'refused'
                  : credentials.passcode === 2470
                    ? 'carol'
                    : 'service reader',
            },
            claims: { department: 'finance' },
          })
        : Effect.fail(makeZerospinError('fixture-passcode-invalid')),
  },
  contracts: {
    performReservationWork,
    createReservation,
  },
  guards: {
    createReservation: ({ claims }) =>
      claims.department === 'audit'
        ? Effect.fail(makeZerospinError('reservation-read-only'))
        : Effect.void,
  },
  aggregateApis: { organization: organizationV1 },
  authorize: props =>
    Effect.gen(function* () {
      const {
        identity: { userId },
        aggregateApis: { organization },
      } = props;
      if (userId === 'refused') return yield* new ActorAccessDenied();
      if (userId === 'carol') {
        const result = yield* organization('organization').canAccessMailbox({
          mailboxId: 'mailbox',
          userId,
        });
        if (result._tag === 'Failure')
          return yield* Effect.fail(result.failure);
        if (!result.success) return yield* new ActorAccessDenied();
      }
    }),
  selections: {
    reservation: reservationQueries.findMany(reservation),
  },
});
