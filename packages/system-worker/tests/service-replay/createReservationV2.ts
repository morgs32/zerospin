import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

export const createReservationV2 = upgradeServiceContractRelease(
  createReservationV1,
  {
    version: 2,
    payload: { expiresAt: primitives.text() },
    up: ({ payload }) =>
      Effect.succeed({ ...payload, expiresAt: String(payload.expiresAt) }),
  },
);
