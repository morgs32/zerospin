import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import * as Effect from 'effect/Effect';

import { renewSelectedReservationV1 as renewSelectedReservation } from '../declarations/contracts/renewSelectedReservationV1.ts';

export const renewSelectedReservationV2 = upgradeContract({
  from: renewSelectedReservation,
  version: 2,
  up: () => Effect.succeed({}),
  down: () => Effect.succeed({}),
});
