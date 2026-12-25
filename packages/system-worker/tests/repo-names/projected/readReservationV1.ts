import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { reservationV1 } from '../../declarations/models/reservationV1.ts';

export const definition = defineServiceContract('readReservation');
export const readReservationV1 = makeContract({
  definition,
  version: 1,
  payload: {},
  models: { reservation: { model: reservationV1, fields: ['expiresAt'] } },
});
