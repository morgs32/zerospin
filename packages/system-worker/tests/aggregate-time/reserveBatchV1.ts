import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const reserveBatch = makeContract({
  definition: defineAggregateContract('reserveBatch'),
  version: 1,
  payload: {},
  operations: { reserve: reservationV1.operations.create },
  program: Effect.fn(function* ({ operations }) {
    for (let index = 0; index < 65; index++) {
      yield* operations.reserve({
        resourceId: `rsv_${index}`,
        attributes: { expiresAt: index },
      });
    }
  }),
});
