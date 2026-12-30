import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { reviewProbeObservation } from './reviewProbeObservationV1.ts';

export const probeObservationExtensionV1 = makeServiceContractExtension(
  reviewProbeObservation,
  {
    models: { reservation: { model: reservationV1, fields: ['expiresAt'] } },
    operations: { extend: reservationV1.operations.update },
    program: Effect.fn(function* ({ db, operations, failures, payload }) {
      const row = yield* db.findFirst(reservationV1, {
        where: { id: payload.reservationId },
      });
      if (!row) {
        return yield* failures.rejected.make({
          message: 'Reservation disappeared',
        });
      }
      yield* operations.extend({
        resourceId: row.id,
        attributes: { expiresAt: row.expiresAt + 1 },
      });
    }),
  },
);
