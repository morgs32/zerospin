import { makeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../../../../packages/system-worker/tests/declarations/contracts/createReservationV1.ts';
import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { expireServiceReservationV1 } from './expireServiceReservationV1.ts';
import { reservationsMemberV1 } from './reservationsMemberV1.ts';
import { reservationsWithoutTrustedGrantV1 } from './reservationsWithoutTrustedGrantV1.ts';

export const reservationsV1 = makeService({
  definition: reservationsWithoutTrustedGrantV1.definition,
  version: 1,
  models: { reservation: reservationV1 },
  actors: { member: reservationsMemberV1 },
  contracts: {
    createReservation: createReservationV1,
    expireReservation: expireServiceReservationV1,
  },
});
