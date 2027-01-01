import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { reminderV1 } from './reminderV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1 },
  actors: { reminder: reminderV1 },
  contracts: { createReservation: createReservationV1 },
  scheduledContracts: { createReservation: createReservationV1 },
  onEvaluatedCommand: ({ command, scheduleCommand }) =>
    command.origin === 'direct' &&
    command.serviceIndex === 1 &&
    command.payload.includes('rsv_wake_source')
      ? Effect.all([
          scheduleCommand(createReservationV1, {
            key: 'first-wake',
            at: Date.UTC(2099, 0, 1),
            payload: { reservationId: 'rsv_first_wake', expiresAt: 1 },
          }),
          scheduleCommand(createReservationV1, {
            key: 'later-wake',
            at: Date.UTC(2099, 0, 2),
            payload: { reservationId: 'rsv_later_wake', expiresAt: 2 },
          }),
        ]).pipe(Effect.asVoid)
      : Effect.void,
});
