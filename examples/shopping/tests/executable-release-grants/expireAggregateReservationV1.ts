import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { modelId } from '@zerospin/core/models/modelId';
import { primitives } from '@zerospin/shapes';

import {
  reservation,
  reservationV1,
} from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

export const expireAggregateReservationV1 = makeContract({
  definition: defineAggregateContract('expireReservation'),
  version: 1,
  payload: {
    resourceId: modelId({ model: reservation }),
    dueAt: primitives.integer(),
  },
  operations: { remove: reservationV1.operations.delete },
  program: ({ payload, operations }) =>
    operations.remove({ resourceId: payload.resourceId }),
});
