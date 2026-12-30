import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { agentReservationV1 } from '../../models/agentReservationV1.ts';

export const expireAggregateReservationV1 = makeContract({
  definition: defineAggregateContract('expireAggregateReservation'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'arv' }) },
  models: {
    agentReservation: {
      model: agentReservationV1,
      fields: ['createdAt', 'updatedAt', 'expiresAt'],
    },
  },
  failures: {
    notSelected: ContractError.schema({ code: 'reservation-not-selected' }),
  },
  operations: { expire: agentReservationV1.operations.delete },
  program: Effect.fn(function* ({ payload, db, failures, operations }) {
    const selected = yield* db.findFirst(agentReservationV1, {
      where: { id: { eq: payload.reservationId } },
    });
    if (selected === undefined) {
      return yield* failures.notSelected.make({
        message: 'Reservation is no longer selected',
      });
    }
    yield* operations.expire({ resourceId: selected.id });
  }),
});
