import { makeService } from '@zerospin/core/service/make/makeService';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { expireServiceReservationV1 } from './expireServiceReservationV1.ts';
import { reservationsMemberV1 } from './reservationsMemberV1.ts';

export const reservationsWithoutTrustedGrantV1 = makeService({
  definition: { name: 'reservations' },
  version: 1,
  models: { reservation: reservationV1 },
  actors: { member: reservationsMemberV1 },
  contracts: { expireReservation: expireServiceReservationV1 },
});
