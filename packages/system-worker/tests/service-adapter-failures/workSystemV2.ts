import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { reservationsSystemActorV1 } from '../declarations/services/reservationsSystemActorV1.ts';

import { performReservationWorkV2 } from './performReservationWorkV2.ts';

export const workSystemV2 = upgradeActor({
  from: reservationsSystemActorV1,
  contracts: { performReservationWork: performReservationWorkV2 },
});
