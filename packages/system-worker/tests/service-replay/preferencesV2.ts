import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { preferencesV1 } from './preferencesV1.ts';

export const employee = makeIdentity({
  employeeId: primitives.text(),
  organizationId: primitives.text(),
});
export const preferencesV2 = upgradeContract({
  from: preferencesV1,
  version: 2,
  payload: { employeeId: employee.employeeId },
  operations: { createReservation: reservationV1.operations.create },
  models: { reservation: { model: reservationV1, fields: ['expiresAt'] } },
  up: ({ payload, history }) =>
    Effect.gen(function* () {
      const facts = history
        ? yield* history.facts({
            identity: makeIdentity({ userId: primitives.text() }),
            claimsSchema: Schema.Struct({ department: Schema.String }),
          })
        : undefined;
      if (!facts) throw new Error('Missing employee');
      return { ...payload, employeeId: facts.identity.userId };
    }),
  down: ({ payload }) =>
    Effect.succeed({
      book: payload.book,
      showReservations: payload.showReservations,
      showName: payload.showName,
    }),
  result: Schema.String,
  program: ({ db, payload, operations }) =>
    Effect.gen(function* () {
      if (payload.book) {
        yield* operations.createReservation({
          resourceId: 'rsv_new',
          attributes: { expiresAt: 42 },
        });
      }
      if (payload.showReservations) yield* db.findMany(reservationV1);
      return payload.employeeId;
    }),
});
