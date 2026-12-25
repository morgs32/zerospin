import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { once } from 'es-toolkit';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

export const registerReservationWorkV3 = once(() =>
  upgradeContract({ from: performReservationWorkV2, version: 3 }),
);
