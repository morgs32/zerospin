import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { bookerV1 } from './bookerV1.ts';
import { extendReservationV2 } from './extendReservationV2.ts';

export const bookerV2 = upgradeActor({
  from: bookerV1,
  version: 2,
  contracts: { extendReservation: extendReservationV2 },
});
