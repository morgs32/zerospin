import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { completeReservationProbe } from './completeReservationProbeV1.ts';

export const completeReservationProbeV2 = upgradeContract({
  from: completeReservationProbe,
  version: 2,
  payload: { providerVersion: primitives.integer() },
  up: ({ payload }) => Effect.succeed({ ...payload, providerVersion: 1 }),
  down: ({ payload: { providerVersion: _providerVersion, ...payload } }) =>
    Effect.succeed(payload),
});
