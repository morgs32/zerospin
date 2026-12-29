import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { rejectProbeObservation } from '../service-external-delivery/rejectProbeObservationV1.ts';
import { reservationNoteV1 } from '../service-queries/reservationNoteV1.ts';

import { employeeReservationV1 } from './employeeReservationV1.ts';

const db = makeQueryDbVersion({
  models: { reservation: reservationV1, reservationNote: reservationNoteV1 },
});
export const employeeV1 = makeActor({
  definition: defineServiceActor({ name: 'employee' }),
  version: 1,
  db,
  authentication: {
    identity: makeIdentity({
      employee: primitives.text(),
      organization: primitives.text(),
    }),
    credentialsSchema: Schema.String,
    claimsSchema: Schema.Struct({ role: Schema.String, quota: Schema.Number }),
    authenticate: ({ credentials }) =>
      Effect.succeed({
        identity: {
          employee: credentials,
          organization: credentials === 'carol' ? 'rsv_blue' : 'rsv_red',
        },
        claims: {
          role: 'private-role',
          quota: credentials === 'unbounded' ? Infinity : 1,
        },
      }),
  },
  accessSchema: Schema.Struct({ permission: Schema.String }),
  authorize: ({ db, identity, claims }) =>
    Effect.gen(function* () {
      if (
        identity.employee === 'bob' &&
        (yield* db.findFirst(reservationV1, { where: { id: 'rsv_red' } }))
      ) {
        return yield* new ActorAccessDenied();
      }
      return { permission: claims.role };
    }),
  selections: {
    reservation: db.findMany(reservationV1, {
      where: { id: { eq: sql.placeholder('organization') } },
    }),
    reservationNote: db.findMany(reservationNoteV1, {
      where: { id: { eq: sql.placeholder('employee') } },
    }),
  },
  exposedModels: { reservation: employeeReservationV1 },
  session: {},
  contracts: { rejectProbeObservation },
});
