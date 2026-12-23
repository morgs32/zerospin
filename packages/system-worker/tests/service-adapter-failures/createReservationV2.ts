import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

export const createReservationV2 = upgradeServiceContractRelease(
  createReservationV1,
  {
    version: 2,
    guard: ({ failures, payload }) =>
      payload.expiresAt === -1
        ? failures.refused.make({ message: 'Guard refused replay' })
        : Effect.void,
  },
);
