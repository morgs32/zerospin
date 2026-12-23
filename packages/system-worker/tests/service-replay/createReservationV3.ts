import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { createReservationV2 } from './createReservationV2.ts';

export const createReservationV3 = upgradeServiceContractRelease(
  createReservationV2,
  {
    version: 3,
    payload: { expiresAt: primitives.integer() },
    up: ({ payload }) =>
      Effect.succeed({ ...payload, expiresAt: Number(payload.expiresAt) + 5 }),
  },
);
