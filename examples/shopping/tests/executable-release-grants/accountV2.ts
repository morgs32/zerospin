import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import * as Effect from 'effect/Effect';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { accountV1 } from './accountV1.ts';
import { expireAggregateReservationV1 } from './expireAggregateReservationV1.ts';

export const accountV2 = upgradeAggregate({
  rebuildFrom: accountV1,
  version: 2,
  contracts: { reserveBatch: null },
  scheduledContracts: { expireReservation: expireAggregateReservationV1 },
  onEvaluatedCommand: ({ command, db, scheduleCommand }) =>
    Effect.gen(function* () {
      if (
        command.outcome._tag !== 'Success' ||
        command.commandName !== 'reserveBatch'
      ) {
        return;
      }
      const reservations = yield* db.findMany(reservationV1);
      for (const row of reservations) {
        yield* scheduleCommand(expireAggregateReservationV1, {
          key: `expiry/${row.id}`,
          at: row.expiresAt,
          payload: { resourceId: row.id, dueAt: row.expiresAt },
        });
      }
    }),
});
