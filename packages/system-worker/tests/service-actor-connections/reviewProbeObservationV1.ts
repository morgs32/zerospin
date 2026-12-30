import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const reviewProbeObservation = makeContract({
  definition: defineServiceContract('reviewProbeObservation'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    approved: primitives.boolean(),
  },
  models: { reservation: { model: reservationV1, fields: [] } },
  failures: {
    rejected: ContractError.schema({ code: 'fixture-continuation-failed' }),
  },
  guard: Effect.fn(function* ({ db, failures, payload }) {
    const selected = yield* db.findFirst(reservationV1, {
      where: { id: payload.reservationId },
    });
    if (!selected || !payload.approved) {
      return yield* failures.rejected.make({
        message: 'fixture continuation failed',
      });
    }
  }),
});
