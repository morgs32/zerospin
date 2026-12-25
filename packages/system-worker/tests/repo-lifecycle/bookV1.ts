import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

export const bookV1 = makeContract({
  definition: defineServiceContract('book'),
  version: 1,
  payload: createReservationV1.payload,
});
