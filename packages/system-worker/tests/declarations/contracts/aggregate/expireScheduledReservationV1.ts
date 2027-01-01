import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { agentReservationV1 } from '../../models/agentReservationV1.ts';

export const expireScheduledReservationV1 = makeContract({
  definition: defineAggregateContract('expireScheduledReservation'),
  version: 1,
  payload: {
    resourceId: primitives.id({ abbreviation: 'arv' }),
    dueAt: primitives.integer(),
  },
  models: {
    agentReservation: {
      model: agentReservationV1,
      fields: ['expiresAt'],
    },
  },
  failures: {
    notSelected: ContractError.schema({ code: 'reservation-not-selected' }),
  },
  operations: { expire: agentReservationV1.operations.delete },
  program: Effect.fn(function* ({ payload, db, failures, operations }) {
    const selected = yield* db.findFirst(agentReservationV1, {
      where: { id: { eq: payload.resourceId } },
    });
    if (selected?.expiresAt !== payload.dueAt) {
      return yield* failures.notSelected.make({
        message: 'Reservation is absent or its expiry changed',
      });
    }
    yield* operations.expire({ resourceId: selected.id });
  }),
});
