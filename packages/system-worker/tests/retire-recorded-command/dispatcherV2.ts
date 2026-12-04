import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { dispatchReservationV1 } from './dispatchReservationV1.ts';

export const dispatcherV2 = makeServiceRelease(
  { name: 'dispatcher' },
  {
    version: 2,
    models: {},
    system: { dispatchReservation: dispatchReservationV1 },
  },
);
