import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeZerospinError } from '@zerospin/error';

import { reservationManagerV1 } from './reservationManagerV1.ts';

export const reservationManagerV2 = upgradeActor({
  from: reservationManagerV1,
  version: 2,
  contracts: { reserveBatch: null },
  guards: {
    reserveBatch: () => makeZerospinError('batch-closed'),
  },
});
