import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { countReservationsDefinitionV1 } from './countReservationsDefinitionV1.ts';
import { reservationCountV1 } from './reservationCountV1.ts';

export const completeCountV1 = makeContinuation({
  definition: defineAggregateContract('completeCount'),
  version: 1,
  continues: countReservationsDefinitionV1,
  models: {
    reservationCount: { model: reservationCountV1, fields: ['count'] },
  },
  operations: {
    create: reservationCountV1.operations.create,
    update: reservationCountV1.operations.update,
  },
  program: Effect.fn(function* ({ db, outcome, operations }) {
    const resourceId = 'cnt_reservations' as const;
    const previous = yield* db.findFirst(reservationCountV1, {
      where: { id: { eq: resourceId } },
    });
    const count = outcome._tag === 'Success' ? outcome.success : -1;
    const input = { resourceId, attributes: { count } };
    if (previous) yield* operations.update(input);
    else yield* operations.create(input);
  }),
});
