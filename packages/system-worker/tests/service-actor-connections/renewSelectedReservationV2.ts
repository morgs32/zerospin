import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';

import { renewSelectedReservationV1 as renewSelectedReservation } from '../declarations/contracts/renewSelectedReservationV1.ts';

export const renewSelectedReservationV2 = upgradeContract({
  from: renewSelectedReservation,
  version: 2,
  up: () => ({}),
  down: () => ({}),
});
