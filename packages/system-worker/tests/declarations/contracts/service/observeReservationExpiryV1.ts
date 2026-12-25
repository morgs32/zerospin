import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { reservation } from '../../models/reservationV1.ts';

export const observeReservationExpiryV1 = makeContract({
  definition: defineServiceContract('observeReservationExpiry'),
  version: 1,
  resource: reservation,
});
