import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import {
  reservation,
  reservationV1,
} from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

export const expireServiceReservationV1 = makeContract({
  definition: defineServiceContract('expireReservation'),
  version: 1,
  resource: reservation,
  operations: { remove: reservationV1.operations.delete },
  program: ({ payload, operations }) =>
    operations.remove({ resourceId: payload.resourceId }),
});
