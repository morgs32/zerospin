import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { systemActorV1 } from './systemActorV1.ts';

export const systemActorV2 = upgradeActor({
  from: systemActorV1,
  deprecated: {
    contracts: { missingHere: systemActorV1.contracts.missingHere },
  },
});
