import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

export const bookV1 = makeServiceContractRelease(
  defineServiceContract('book'),
  {
    version: 1,
    payload: createReservationV1.payload,
  },
);
