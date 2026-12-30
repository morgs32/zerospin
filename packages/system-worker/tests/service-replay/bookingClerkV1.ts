import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { bookClerkReservationV1 } from './bookClerkReservationV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
let deniedClerkAdmitted = false;
export function resetBookingClerkPolicy() {
  deniedClerkAdmitted = false;
}

export const bookingClerkV1 = makeActor({
  definition: defineServiceActor({ name: 'bookingClerk' }),
  version: 1,
  db,
  authentication: {
    identity: makeIdentity({ reservationId: primitives.text() }),
    credentialsSchema: Schema.String,
    authenticate: () => Effect.die('replay fixture does not authenticate'),
  },
  accessSchema: Schema.Struct({ desk: Schema.NullOr(Schema.String) }),
  authorize: ({ identity }) =>
    Effect.gen(function* () {
      if (identity.reservationId === 'rsv_denied') {
        if (deniedClerkAdmitted) return yield* new ActorAccessDenied();
        // The direct admission check passes before the policy denies execution.
        deniedClerkAdmitted = true;
      } else if (identity.reservationId !== 'rsv_legacy') {
        return yield* Effect.die('The older Actor reauthorized a replay');
      }
      return { desk: null };
    }),
  selections: {
    reservation: db.findMany(reservationV1, {
      where: { id: { eq: sql.placeholder('reservationId') } },
    }),
  },
  contracts: { bookClerkReservation: bookClerkReservationV1 },
  guards: {
    bookClerkReservation: ({ access }) =>
      Effect.gen(function* () {
        if ((yield* access.desk) !== null) {
          return yield* makeZerospinError('clerk-desk-invalid');
        }
      }),
  },
});
