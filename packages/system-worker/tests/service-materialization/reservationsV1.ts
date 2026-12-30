import { makeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { reader } from './readerV1.ts';

export const reservations = makeService({
  definition: { name: 'reservations' },
  version: 1,
  models: { reservation },
  actors: { reader },
  contracts: { createReservation: createReservationV1 },
});
