import { upgradeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { expireServiceReservationV1 } from './expireServiceReservationV1.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  rebuildFrom: reservationsV1,
  version: 2,
  contracts: { createReservation: null },
  scheduledContracts: { expireReservation: expireServiceReservationV1 },
  onEvaluatedCommand: ({ command, db, scheduleCommand }) =>
    Effect.gen(function* () {
      if (
        command.outcome._tag !== 'Success' ||
        command.commandName !== 'createReservation'
      ) {
        return;
      }
      const reservations = yield* db.findMany(reservationV1);
      for (const row of reservations) {
        yield* scheduleCommand(expireServiceReservationV1, {
          key: `expiry/${row.id}`,
          at: row.expiresAt,
          payload: { resourceId: row.id, dueAt: row.expiresAt },
        });
      }
    }),
});
