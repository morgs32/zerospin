import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { accountSystemActorV2 } from './accountSystemActorV2.ts';

export const accountSystemActorV3 = upgradeActor({
  from: accountSystemActorV2,
  version: 3,
  deprecated: {
    contracts: { requestCount: null, expireAggregateReservation: null },
  },
});
