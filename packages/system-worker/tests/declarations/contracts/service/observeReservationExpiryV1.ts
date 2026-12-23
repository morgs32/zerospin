import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceAgentContractRelease } from '@zerospin/core/contracts/make/makeServiceAgentContractRelease';

import { reservation } from '../../models/reservationV1.ts';

export const observeReservationExpiryV1 = makeServiceAgentContractRelease(
  defineServiceContract('observeReservationExpiry'),
  { version: 1, resource: reservation },
);
