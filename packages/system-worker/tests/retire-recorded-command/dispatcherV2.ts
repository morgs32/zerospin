import { makeService } from '@zerospin/core/service/make/makeService';

import { dispatchReservationV1 } from './dispatchReservationV1.ts';

export const dispatcherV2 = makeService({
  definition: { name: 'dispatcher' },
  version: 2,
  models: {},
  contracts: { dispatchReservation: dispatchReservationV1 },
});
