import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { observeTimeV1 } from './observeTimeV1.ts';

const reserveBatch = makeContract({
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

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { reservation: reservationV1 },
  actors: {},
  system: { reserveBatch, observeTime: observeTimeV1 },
  external: {},
});
